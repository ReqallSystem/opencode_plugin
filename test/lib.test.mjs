import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ReqallClient, decodeToolResult, displayPath, fileContext, checkServer, isOwnEvent, payloadOf, pollUpdates, readSettings,
  resolveApiKey, searchQuery, sessionLabel, taskContext,
} from '../lib/reqall.mjs';
import {
  adopt, beginTurn, bindProject, carryOver, commandsOf, dueFile, fileNote, intentRequest, isMutatingCommand, isTrivialPrompt, newSession,
  mergeTurn, noteReqall, noteWork, pending, reqallCall, saveRequest, selectionText, statusText, toolPath, turnContext,
} from '../lib/session.mjs';
import { FAKE_URL, fakeReqall, saved, testEnv } from './fake-reqall.mjs';

const clientFor = (fake, env = {}) => new ReqallClient({ env: testEnv(env), fetch: fake.fetch });
function started(project = 'acme/widgets') {
  const state = newSession();
  bindProject(state, project);
  beginTurn(state);
  return state;
}
const write = (state, record, links, op = 'remember') => noteReqall(state, reqallCall(`reqall__${op}`, {}), saved(record, links));

test('session labels are stable, prefixed and opaque', () => {
  assert.equal(sessionLabel('host', 'abc'), sessionLabel('host', 'abc'));
  assert.match(sessionLabel('host', 'abc'), /^host:[0-9a-f]{32}$/);
  assert.notEqual(sessionLabel('host', 'abc'), sessionLabel('host', 'abd'));
  assert.equal(sessionLabel('host', ''), '');
});

test('the only credential read is REQALL_API_KEY', () => {
  assert.equal(resolveApiKey({ REQALL_API_KEY: ' rq_x ' }), 'rq_x');
  assert.equal(resolveApiKey({ HOME: '/home/someone', XDG_CONFIG_HOME: '/home/someone/.config' }), '');
});

test('fields the server does not list are never sent', async () => {
  const fake = fakeReqall();
  const client = clientFor(fake);
  await client.call('upsert_record', { title: 't', session_id: 'forged', made_up: 1 }, { sessionId: 'host:1' });
  await client.call('search', { query: 'q' }, { sessionId: 'host:1' });
  assert.deepEqual(fake.named('upsert_record')[0].args, { title: 't', session_id: 'host:1' });
  assert.deepEqual(fake.named('search')[0].args, { query: 'q' });
  assert.equal(fake.calls.filter((c) => c.method === 'tools/list').length, 1, 'tools/list is cached');
  assert.deepEqual(await client.call('no_such_tool'), { ok: false, error: 'unsupported' });
});

test('client fails open without credentials or on HTTP errors', async () => {
  const fake = fakeReqall({ fail: true });
  const none = new ReqallClient({ env: { REQALL_URL: FAKE_URL }, fetch: fake.fetch });
  assert.deepEqual(await none.call('search', { query: 'q' }), { ok: false, error: 'auth_missing' });
  assert.equal(fake.calls.length, 0);
  assert.equal((await clientFor(fake).call('search', { query: 'q' })).error, 'http_503');
});

test('results are decoded from every wrapping, and body text is never read as a result', () => {
  const envelope = { ok: true, data: { record: { id: 5 } } };
  for (const shape of [envelope, JSON.stringify(envelope), `[spec] #5 saved\n${JSON.stringify(envelope)}`, [{ type: 'text', text: JSON.stringify(envelope) }],
    { structuredContent: envelope }, { content: [{ type: 'text', text: JSON.stringify(envelope) }] }, { output: JSON.stringify(envelope) },
    { type: 'MCP', output: { OkayOutput: `done\n${JSON.stringify(envelope)}` } }]) {
    assert.deepEqual(payloadOf(shape), envelope);
  }
  assert.equal(payloadOf('plain text'), undefined);
  assert.equal(decodeToolResult({ isError: true, content: [{ type: 'text', text: 'x' }] }).ok, false);
  const refused = decodeToolResult({ content: [{ type: 'text', text: '{"ok":false,"error":{"code":"duplicate_candidate"}}' }] });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'duplicate_candidate');
});

test('task context uses the intent tools with bounded bodies, and leaves stale records and dreams out', async () => {
  const fake = fakeReqall();
  const context = await taskContext(clientFor(fake), { projectName: 'acme/widgets', query: 'export', label: 'host:1' });
  assert.equal(context.projectId, 42);
  assert.equal(fake.named('search').length, 0);
  assert.equal(fake.named('recall')[0].args.max_body_chars, 4000);
  assert.match(context.text, /#7 spec\/open: SPEC: widget export\n  Export lives in/);
  assert.match(context.text, /Blocking other work \(1\):\n- #30/);
  assert.match(context.text, /Link gaps: spec_tested 2/);
  assert.match(context.text, /#20 proc\/open: PROC: Release/);
  assert.doesNotMatch(context.text, /old exporter|DREAM|Old release/);
  const later = await taskContext(clientFor(fake), { projectName: 'acme/widgets', query: 'export', full: false, projectId: 42, shown: [7, 9] });
  assert.equal(later.text, '', 'nothing new adds nothing');
});

test('task context falls back on an older server, and says so when Reqall is down', async () => {
  const older = fakeReqall({ older: true });
  const context = await taskContext(clientFor(older), { projectName: 'acme/widgets', query: 'export', label: 'host:1' });
  assert.deepEqual(older.calls.filter((c) => c.method === 'tools/call').map((c) => c.name), ['upsert_project', 'search', 'list_records']);
  assert.deepEqual(older.named('search')[0].args, { query: 'export', project_name: 'acme/widgets', limit: 5 });
  assert.match(context.text, /### Unfinished work\n- #7/);
  assert.doesNotMatch(context.text, /DREAM/);
  const down = await taskContext(clientFor(fakeReqall({ fail: true })), { projectName: 'acme/widgets', query: 'export' });
  assert.equal(down.ok, false);
  assert.match(down.text, /http_503.*tell the user that memory was not used/);
});

test('file lookup is a literal search plus what the change affects', async () => {
  const fake = fakeReqall({ affected: [{ id: 50, kind: 'test', status: 'open', title: 'TEST: export' }] });
  const client = clientFor(fake);
  const hit = await fileContext(client, { projectName: 'acme/widgets', path: '/repo/src/export.ts', cwd: '/repo' });
  assert.equal(fake.named('search')[0].args.query, 'src/export.ts');
  assert.equal(fake.named('search')[0].args.max_body_chars, 2000);
  assert.match(hit.text, /#7 spec\/open/);
  assert.doesNotMatch(hit.text, /#9\b|#10/);
  assert.match(hit.text, /Only related to #7: #99/);
  assert.match(hit.text, /Changing #7 affects: #50/);
  const miss = await fileContext(client, { projectName: 'acme/widgets', path: 'src/index.ts', cwd: '/repo' });
  assert.equal(miss.text, '', 'a miss adds nothing');
  assert.equal(displayPath('/elsewhere/a.ts', '/repo'), '/elsewhere/a.ts');
});

test('updates leave out only this session\'s own writes', async () => {
  assert.equal(isOwnEvent({ actor: 'self', session_id: 'h:1' }, 'h:1'), true);
  assert.equal(isOwnEvent({ actor: 'self', session_id: 'h:2' }, 'h:1'), false);
  assert.equal(isOwnEvent({ actor: 'self', session_id: null, record_id: 3 }, 'h:1', [3]), false);
  assert.equal(isOwnEvent({ actor: 'self', record_id: 3 }, 'h:1', [3]), true, 'older server');
  const events = [{ actor: 'self', session_id: 'h:1', record_id: 1 }, { actor: 'other', session_id: null, record_id: 2, action: 'record.updated', title: 'T' }];
  const client = clientFor(fakeReqall({ events }));
  const args = { projectName: 'p', projectId: 42, label: 'h:1' };
  const first = await pollUpdates(client, args);
  assert.equal(first.text, '');
  const second = await pollUpdates(client, { ...args, sub: first.sub });
  assert.match(second.text, /record\.updated #2: T/);
  assert.doesNotMatch(second.text, /#1/);
  assert.equal((await pollUpdates(client, { ...args, sub: second.sub })).text, '', 'a quiet turn adds nothing');
});

test('commands: work is told from noise', () => {
  for (const command of ['git status && ls', 'git commit -m "x; rm -rf y" && git push', 'cat a | grep "b|c" | sort > /dev/null 2>&1', 'cd x && rg foo',
    'git -C /x log | head', 'echo "a > b"', "sed -n '1,5p' f", 'gh pr create --title x', 'node "/p/scripts/reqall-status.mjs" "id"']) assert.equal(isMutatingCommand(command), false, command);
  for (const command of ['npm run build', 'cat a > b', "sed -i 's/a/b/' f", 'find . -name x -delete', 'FOO=1 make', 'git reset --hard', 'sudo pacman -S x']) {
    assert.equal(isMutatingCommand(command), true, command);
  }
  assert.deepEqual(commandsOf({ commands: [{ command: 'npm', args: ['test'] }] }), ['npm test']);
  assert.equal(toolPath({ patchText: '*** Begin Patch\n*** Update File: src/a.ts\n' }), 'src/a.ts');
  assert.equal(isTrivialPrompt('thanks!'), true);
  assert.equal(isTrivialPrompt('/reqall-status'), true);
  assert.equal(isTrivialPrompt('/reqall:triage the login bug'), false);
  assert.equal(isTrivialPrompt('fix the export bug'), false);
});

test('session state keeps no command arguments', () => {
  const state = started();
  noteWork(state, 'bash', { command: 'TOKEN=hunter2 curl -H "Authorization: hunter2" https://x' });
  assert.deepEqual(state.work, ['curl command']);
  assert.doesNotMatch(JSON.stringify(state), /hunter2/);
});

test('Reqall calls are recognised however the host names them', () => {
  for (const name of ['reqall__remember', 'reqall_remember', 'mcp__reqall__remember', 'mcp__plugin_reqall_reqall__remember', 'MCP:remember']) {
    assert.equal(reqallCall(name, {})?.op, 'remember', name);
  }
  assert.deepEqual(reqallCall('use_tool', { tool_name: 'reqall__reconcile', tool_input: '{"links":[]}' }), { op: 'reconcile', input: { links: [] } });
  assert.deepEqual(reqallCall('reqall__remember', { tool_name: 'reqall__remember', tool_input: { kind: 'work' } }), { op: 'remember', input: { kind: 'work' } });
  assert.equal(reqallCall('other__search', {}), null);
  assert.equal(reqallCall('MCP:search', {}), null, 'too common a name to claim');
  assert.equal(reqallCall('bash', { command: 'reqall' }), null);
});

test('a write counts as saved only with the record in its result', () => {
  for (const output of [undefined, 'ok', { isError: true, content: [] }, { content: [{ type: 'text', text: '{"ok":false,"error":{"code":"duplicate_candidate"}}' }] }]) {
    const state = started();
    noteWork(state, 'edit', { path: 'a.ts' });
    noteReqall(state, reqallCall('reqall__remember', {}), output);
    assert.equal(pending(state).work, true);
  }
  const state = started();
  noteWork(state, 'edit', { path: 'a.ts' });
  write(state, { id: 1, kind: 'dream', status: 'open' });
  assert.equal(pending(state).work, true, 'a dream saves no work');
  noteReqall(state, reqallCall('reqall__remember', {}), saved({ id: 2, kind: 'work', status: 'resolved' }), { foreign: true });
  assert.equal(pending(state).work, true, 'a delegated agent does not vouch for the session');
  write(state, { id: 3, kind: 'work', status: 'resolved' });
  assert.equal(pending(state).work, false);
});

test('intent stays owed until finished work implements it or an open task blocks it', () => {
  const implemented = (source, action = 'created') => [{ target_id: 5, relationship: 'implements', direction: 'outgoing', action, source }];
  const state = started();
  write(state, { id: 5, kind: 'spec', status: 'open', title: 'SPEC: x' });
  assert.equal(pending(state).intents.length, 0, 'not started, nothing owed');
  noteWork(state, 'edit', { path: 'a.ts' });
  write(state, { id: 6, kind: 'work', status: 'active' }, implemented());
  assert.equal(pending(state).intents.length, 1, 'progress is not an outcome');
  noteReqall(state, reqallCall('reqall__reconcile', {}), JSON.stringify({ ok: true, data: { status_updates_applied: [{ id: 6, status: 'resolved', action: 'updated' }] } }));
  assert.equal(pending(state).intents.length, 0);

  const failedLink = started();
  write(failedLink, { id: 5, kind: 'spec', status: 'open', title: 'SPEC: x' });
  noteWork(failedLink, 'edit', { path: 'a.ts' });
  write(failedLink, { id: 6, kind: 'work', status: 'resolved' }, implemented(6, 'error'));
  assert.equal(pending(failedLink).intents.length, 1, 'a failed link settles nothing');
  noteReqall(failedLink, reqallCall('reqall__remember', {}), saved({ id: 8, kind: 'todo', status: 'open' }, [{ target_id: 5, relationship: 'blocks', direction: 'outgoing', action: 'created' }]));
  assert.equal(pending(failedLink).intents.length, 0);
});

test('save requests are bounded', () => {
  const state = started();
  assert.equal(saveRequest(state), '', 'nothing owed');
  write(state, { id: 5, kind: 'spec', status: 'open', title: 'SPEC: x' });
  noteWork(state, 'edit', { path: 'a.ts' });
  const now = Date.now();
  const first = saveRequest(state, { label: 'h:1', now });
  assert.match(first, /reqall-persist.*session_id="h:1".*#5 spec "SPEC: x"/s);
  assert.equal(saveRequest(state, { now }), '', 'declined: not asked again');
  write(state, { id: 6, kind: 'work', status: 'resolved' });
  assert.match(saveRequest(state, { now }), /no finished outcome .* is linked to #5/);
  assert.equal(saveRequest(state, { now }), '', 'one follow-up');
  beginTurn(state);
  assert.equal(saveRequest(state, { now }), '', 'no new work');
  noteWork(state, 'edit', { path: 'b.ts' });
  assert.equal(saveRequest(state, { now: now + 60_000 }), '', 'inside the interval');
  assert.match(saveRequest(state, { now: now + 31 * 60_000 }), /b\.ts/);
});

test('turn context: full once, then only news, and full again after compaction', async () => {
  const fake = fakeReqall();
  const client = clientFor(fake);
  const settings = readSettings({});
  const state = started();
  const options = { prompt: 'Add CSV export', label: 'h:1', host: 'Test', settings };
  const first = await turnContext(client, state, options);
  assert.match(first, /project_name="acme\/widgets"/);
  assert.match(first, /### Procedures/);
  assert.match(first, /reqall-intend/);
  assert.equal(await turnContext(client, state, { ...options, prompt: 'thanks' }), '');
  const second = await turnContext(client, state, options);
  assert.doesNotMatch(second, /### /);
  noteWork(state, 'edit', { path: 'a.ts' });
  state.restore = true;
  const restored = await turnContext(client, state, options);
  assert.match(restored, /Keep across compaction.*Not saved yet: a\.ts/s);
  assert.match(restored, /### Procedures/);
  const keyless = await turnContext(new ReqallClient({ env: {} }), started(), options);
  assert.match(keyless, /has not looked anything up.*Run reqall-context/s);
  assert.equal(await turnContext(client, state, { ...options, settings: readSettings({ REQALL_AUTO_CONTEXT: 'off' }) }), '');
});

test('file notes and intent reminders are throttled', async () => {
  const state = started();
  assert.equal(dueFile(state, 'a.ts'), true);
  assert.equal(dueFile(state, 'a.ts'), false);
  assert.equal(dueFile(state, 'a.ts', { now: Date.now() + 31 * 60_000 }), true);
  for (let i = 0; i < 20; i += 1) dueFile(state, `f${i}.ts`);
  assert.equal(state.lookups, 8, 'at most eight lookups a turn');
  const settings = readSettings({});
  const keyless = started();
  assert.match(await fileNote(new ReqallClient({ env: {} }), keyless, 'a.ts', { settings }), /call search with its path/);
  assert.equal(await fileNote(new ReqallClient({ env: {} }), keyless, 'b.ts', { settings }), '');
  assert.match(intentRequest(state, 'implement the export'), /reqall-intend/);
  assert.equal(intentRequest(state, 'implement more'), '');
  assert.equal(intentRequest(started(), 'what does this do?'), '');
});

test('status and carry-over say what is unsaved', () => {
  const state = started();
  noteWork(state, 'edit', { path: 'a.ts' });
  const text = statusText(state, { host: 'Test', label: 'h:1', configured: false, reachable: false, settings: readSettings({}), url: FAKE_URL });
  assert.match(text, /no REQALL_API_KEY/);
  assert.match(text, /Project: acme\/widgets/);
  assert.match(text, /Unsaved work: a\.ts/);
  assert.match(carryOver(state, 'h:1'), /session label "h:1"/);
});

test('an older server without bodies or directions still gets file notes and dependencies', async () => {
  const fake = fakeReqall({ older: true, records: [{ id: 7, kind: 'spec', status: 'open', title: 'SPEC: widget export', body: 'Lives in src/export.ts.' }, { id: 8, kind: 'info', status: 'active', title: 'Other', body: 'x' }] });
  const { text } = await fileContext(clientFor(fake), { projectName: 'acme/widgets', path: 'src/export.ts', cwd: '/repo' });
  assert.match(text, /#7 spec\/open.*Lives in src\/export\.ts.*Links of #7.*#50 tests #7/s);
  assert.doesNotMatch(text, /#8|#3/);
});

test('secrets in a prompt are not sent as a search', () => {
  const query = searchQuery('Fix login for https://bob:hunter2@db.example.com/x, password: "correct horse", API_KEY=abc123, '
    + 'Authorization: Bearer abcdefgh12345678 and ' + ['gh', 'p_', '16C7e42F292c6912E7710c838347Ae178B4a'].join('') + ' in src/lib/auth-provider-configuration.ts');
  assert.doesNotMatch(query, /hunter2|correct|abc123|abcdefgh|ghp_/);
  assert.doesNotMatch(searchQuery('Deploy with --password hunter2 or --api-key "x y"; the password is swordfish'), /hunter2|x y|swordfish/);
  assert.match(query, /Fix login.*db\.example\.com.*src\/lib\/auth-provider-configuration\.ts/);
  assert.equal(searchQuery('Change the token refresh in session_store_v2'), 'Change the token refresh in session_store_v2');
});

test('the key goes only where the user said it belongs', () => {
  const keyFor = (url, extra) => { const env = { REQALL_API_KEY: 'k', ...extra }; checkServer(env, url); return resolveApiKey(env); };
  assert.equal(keyFor(undefined), 'k');
  assert.equal(keyFor('https://www.reqall.net/mcp/'), 'k');
  assert.equal(keyFor('https://memory.example.com/mcp'), '');
  assert.equal(keyFor('https://memory.example.com/mcp', { REQALL_URL: 'https://memory.example.com' }), 'k');
});

test('a sign-in check is never answered from the cache', async () => {
  const fake = fakeReqall();
  const client = clientFor(fake);
  assert.equal(await client.check(), true);
  await client.listTools();
  client.fetch = async () => new Response('no', { status: 401 });
  assert.ok(await client.listTools());
  assert.equal(await client.check(), false);
});

test('a part of the context that could not be read is tried again, a few times', async () => {
  const failing = ['upsert_project'];
  const client = clientFor(fakeReqall({ failing }));
  const state = started();
  const options = { prompt: 'Add CSV export', label: 'h:1', host: 'Test', settings: readSettings({}) };
  assert.match(await turnContext(client, state, options), /not read: the project could not be resolved/);
  failing.pop();
  assert.match(await turnContext(client, state, options), /### Unfinished work\n[^]*### Procedures/);
  failing.push('unfinished');
  const other = started();
  for (let i = 0; i < 3; i += 1) assert.match(await turnContext(client, other, options), /lookup failed/);
  assert.doesNotMatch(await turnContext(client, other, options), /lookup failed/);
});

test('each project keeps its own unsaved work', () => {
  const state = started('acme/a');
  state.projectId = 1;
  noteWork(state, 'edit', { path: 'a.ts' });
  write(state, { id: 5, project_id: 1, kind: 'spec', status: 'open', title: 'SPEC: a' });
  bindProject(state, 'acme/b');
  state.projectId = 2;
  assert.deepEqual(pending(state), { work: false, intents: [] });
  assert.match(statusText(state, { host: 'T', label: '', configured: false, settings: readSettings({}), url: '' }), /other projects: acme\/a/);
  noteWork(state, 'edit', { path: 'b.ts' });
  const request = saveRequest(state);
  assert.match(request, /b\.ts.*project_name="acme\/b"/);
  assert.doesNotMatch(request, /a\.ts/);
  write(state, { id: 6, project_id: 2, kind: 'work', status: 'resolved' });
  assert.match(saveRequest(state), /a\.ts.*project_name="acme\/a"/);
  write(state, { id: 7, project_id: 1, kind: 'work', status: 'resolved' }, [{ target_id: 5, relationship: 'implements', direction: 'outgoing', action: 'created' }]);
  assert.equal(state.project, 'acme/b');
  bindProject(state, 'acme/a');
  assert.deepEqual(pending(state), { work: false, intents: [] });
});

test('only a record of what happened, in this project, covers the work', () => {
  const state = started();
  state.projectId = 1;
  noteWork(state, 'edit', { path: 'a.ts' });
  write(state, { id: 1, project_id: 9, kind: 'info', status: 'active' });
  assert.equal(pending(state).work, true, 'saved to another project');
  write(state, { id: 2, project_id: 1, kind: 'issue', status: 'open' });
  assert.equal(pending(state).work, true, 'still to be done');
  write(state, { id: 3, project_id: 1, kind: 'issue', status: 'resolved' });
  assert.equal(pending(state).work, false);
});

test('links settle an intent only while they exist and their source is known', () => {
  const state = started();
  write(state, { id: 5, kind: 'spec', status: 'open', title: 'SPEC: x' });
  noteWork(state, 'edit', { path: 'a.ts' });
  const call = (op, input, data) => noteReqall(state, reqallCall(`reqall__${op}`, input), JSON.stringify({ ok: true, data }));
  call('reconcile', {}, { links_applied: [{ source_id: 8, target_id: 5, relationship: 'implements', action: 'created', link: { id: 70 } }] });
  assert.equal(pending(state).intents.length, 1, 'nothing is known of #8');
  call('recall', {}, { results: [{ id: 8, kind: 'work', status: 'resolved' }] });
  assert.equal(pending(state).intents.length, 0);
  call('delete_link', { id: 70 }, { deleted: true });
  assert.equal(pending(state).intents.length, 1);
  call('delete_record', { id: 5 }, { deleted: true });
  assert.equal(pending(state).intents.length, 0);
});

test('a delegated agent\'s own session is taken over', () => {
  const state = started();
  write(state, { id: 1, kind: 'work', status: 'resolved' });
  const child = started();
  noteWork(child, 'bash', { command: 'npm run migrate' });
  adopt(state, child);
  assert.equal(pending(state).work, true);
  assert.deepEqual(state.work, ['npm command']);
});

test('the arguments of a Reqall command do not select a project', () => {
  for (const prompt of ['/reqall-sleep project_name=other', '/reqall:sleep project_name=other', 'Use the reqall-sleep skill. project_name=other']) assert.equal(selectionText(prompt), '');
  assert.equal(selectionText('Work on project_name=other'), 'Work on project_name=other');
});

test('context found for an earlier prompt or project is not taken in', () => {
  const state = started('acme/a');
  const copy = structuredClone(state);
  assert.equal(mergeTurn(state, copy), true);
  beginTurn(state);
  assert.equal(mergeTurn(state, copy), false);
  const other = structuredClone(state);
  bindProject(state, 'acme/b');
  assert.equal(mergeTurn(state, other), false);
});

test('a save that names only an unknown project id covers nothing', () => {
  const state = started();
  noteWork(state, 'edit', { path: 'a.ts' });
  write(state, { id: 1, project_id: 77, kind: 'info', status: 'active' });
  assert.equal(pending(state).work, true);
  noteReqall(state, reqallCall('reqall__upsert_project', {}), JSON.stringify({ ok: true, data: { project: { id: 42, name: 'acme/widgets' } } }));
  write(state, { id: 2, project_id: 42, kind: 'work', status: 'resolved' });
  assert.equal(pending(state).work, false);
});

test('only an open task or a finished outcome settles an intent', () => {
  const owed = (kind, status, relationship) => {
    const state = started();
    write(state, { id: 5, kind: 'spec', status: 'open', title: 'SPEC: x' });
    noteWork(state, 'edit', { path: 'a.ts' });
    write(state, { id: 6, kind, status }, [{ target_id: 5, relationship, direction: 'outgoing', action: 'created' }]);
    return pending(state).intents.length;
  };
  for (const args of [['info', 'active', 'blocks'], ['todo', 'resolved', 'blocks'], ['work', 'archived', 'implements'], ['work', 'active', 'implements']]) assert.equal(owed(...args), 1, args.join());
  for (const args of [['todo', 'open', 'blocks'], ['work', 'resolved', 'implements'], ['issue', 'resolved', 'implements']]) assert.equal(owed(...args), 0, args.join());
});

test('an intent a delegated agent worked on stays owed, and so does work in many projects', () => {
  const child = started();
  write(child, { id: 5, kind: 'spec', status: 'open', title: 'SPEC: x' });
  noteWork(child, 'edit', { path: 'a.ts' });
  const parent = started();
  adopt(parent, child);
  assert.equal(pending(parent).intents.length, 1);
  noteWork(parent, 'edit', { path: 'b.ts' });
  for (let i = 0; i < 12; i += 1) bindProject(parent, `acme/p${i}`);
  assert.match(carryOver(parent), /for other projects: acme\/widgets\./);
  assert.ok(Object.keys(parent.others).length <= 6);
});
