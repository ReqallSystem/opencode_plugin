import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ReqallClient, decodeToolResult, displayPath, fileContext, isOwnEvent, payloadOf, pollUpdates, readSettings, resolveApiKey,
  sessionLabel, taskContext,
} from '../lib/reqall.mjs';
import {
  beginTurn, bindProject, carryOver, commandsOf, dueFile, fileNote, intentRequest, isMutatingCommand, isTrivialPrompt, newSession,
  noteReqall, noteWork, pending, reqallCall, saveRequest, statusText, toolPath, turnContext,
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
  assert.doesNotMatch(hit.text, /#9|#10|loosely related/);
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
  assert.match(saveRequest(state, { now }), /no outcome is linked to #5/);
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
