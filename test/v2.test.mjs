import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import plugin from '../index.js';
import { appendText, createSetup } from '../src/v2.js';
import { fakeReqall, saved, testEnv } from './fake-reqall.mjs';

/** The parts of the OpenCode 2 plugin context this plugin uses. */
async function load({ options = {}, env = {}, reqall = {}, parents = {}, mcp = {} } = {}) {
  const fake = fakeReqall(reqall);
  const hooks = {};
  const out = { mcp: { ...mcp }, skills: {}, commands: {}, synthetic: [], prompts: [] };
  const deleted = [];
  let wake = () => {};
  const editor = (store, id = 'id') => ({
    get: (key) => store[key], set: (key, value) => { store[key] = value; }, add: (value) => { store[value[id]] = value; },
  });
  const ctx = {
    options,
    location: { directory: '/tmp' },
    mcp: { transform: async (f) => f(editor(out.mcp)), list: async () => ({ data: [{ name: 'reqall', status: { status: 'needs_auth' } }] }) },
    skill: { transform: async (f) => f(editor(out.skills)) },
    command: { transform: async (f) => f(editor(out.commands, 'name')) },
    session: {
      hook: async (name, handler) => { hooks[name] = handler; },
      get: async ({ sessionID }) => ({ id: sessionID, parentID: parents[sessionID] }),
      synthetic: async (input) => { out.synthetic.push(input); },
      prompt: async (input) => { out.prompts.push(input); },
    },
    tool: { hook: async (name, handler) => { hooks[name] = handler; } },
    event: {
      async* subscribe({ signal }) {
        while (!signal.aborted) {
          if (deleted.length) yield { type: 'session.deleted', data: { sessionID: deleted.shift() } };
          else await new Promise((resolve) => { wake = resolve; signal.addEventListener('abort', resolve, { once: true }); });
        }
      },
    },
  };
  const cleanup = await createSetup({ env: testEnv(env), fetch: fake.fetch })(ctx);
  return {
    hooks, out, fake, cleanup,
    say: (text, sessionID = 's1') => hooks.prompt({ sessionID, delivery: 'steer', prompt: { text } }),
    async tool(tool, input, { result = { content: 'ok' }, error, sessionID = 's1' } = {}) {
      const event = { tool, input, sessionID, status: error ? 'error' : 'completed', ...(error ? { error: { message: error } } : { result }) };
      await hooks['execute.after'](event);
      return event;
    },
    idle: (background = [], sessionID = 's1') => hooks['experimental.idle']({ sessionID, background }),
    async remove(id) {
      deleted.push(id);
      wake();
      await new Promise((resolve) => { setTimeout(resolve, 20); });
    },
  };
}

test('one export serves both OpenCode majors', () => {
  assert.equal(plugin.id, 'reqall');
  assert.equal(typeof plugin.setup, 'function');
  assert.equal(typeof plugin.server, 'function');
});

test('setup adds the MCP server, skills and commands without overriding the user', async () => {
  const { out, cleanup } = await load();
  assert.deepEqual(out.mcp.reqall, { type: 'remote', url: 'https://reqall.test/mcp', headers: { Authorization: 'Bearer rq_test' }, oauth: false });
  assert.equal(Object.keys(out.skills).length, 9);
  assert.equal(out.skills['reqall-sleep'].autoinvoke, false);
  assert.equal(out.skills['reqall-context'].autoinvoke, undefined);
  assert.doesNotMatch(out.skills['reqall-context'].content, /^---/);
  assert.equal(Object.keys(out.commands).length, 10);
  cleanup();
  const oauth = await load({ env: { REQALL_API_KEY: '' } });
  assert.deepEqual(oauth.out.mcp.reqall, { type: 'remote', url: 'https://reqall.test/mcp' });
  oauth.cleanup();
  const mine = await load({ mcp: { reqall: { type: 'remote', url: 'https://mine' } } });
  assert.equal(mine.out.mcp.reqall.url, 'https://mine');
  mine.cleanup();
  const off = await load({ options: { mcp: false, instructions: false } });
  assert.deepEqual(off.out.mcp, {});
  assert.equal(off.hooks.context, undefined);
  off.cleanup();
});

test('a prompt gets its context as a synthetic message that does not wake the session', async () => {
  const { hooks, out, say, cleanup } = await load();
  const event = { system: [] };
  hooks.context(event);
  assert.match(event.system[0].text, /Reqall Memory Autopilot/);
  await say('thanks');
  assert.equal(out.synthetic.length, 0);
  await say('Add CSV export to widgets');
  assert.equal(out.synthetic.length, 1);
  assert.equal(out.synthetic[0].resume, false);
  assert.match(out.synthetic[0].text, /project_name="acme\/widgets".*session_id="opencode:[0-9a-f]{32}".*#7 spec\/open/s);
  cleanup();
});

test('files get a note on their first read, whatever shape the result has', async () => {
  const { say, tool, cleanup } = await load();
  await say('Add CSV export');
  assert.match((await tool('read', { path: 'src/export.ts' })).result.content, /^ok\n\n.*Records about src\/export\.ts/s);
  assert.equal((await tool('edit', { path: 'src/export.ts' })).result.content, 'ok', 'once per interval');
  assert.deepEqual(appendText({ content: [{ type: 'text', text: 'a' }] }, 'b').content, [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]);
  cleanup();
});

test('going idle asks for a save only while work is unsaved', async () => {
  const { out, say, tool, idle, cleanup } = await load();
  await say('Refactor the exporter');
  const asked = () => out.synthetic.filter((m) => /Run reqall-persist with/.test(m.text));
  await tool('shell', { command: 'git status' });
  await tool('edit', { path: 'a.ts' }, { error: 'no match' });
  await idle();
  assert.equal(asked().length, 0);
  await tool('edit', { path: 'a.ts' });
  await idle([{ kind: 'subagent', sessionID: 's1' }]);
  assert.equal(asked().length, 0, 'waits for its own subagent');
  await idle();
  await idle();
  assert.equal(asked().length, 1);
  assert.equal(asked()[0].resume, undefined, 'this one starts the agent');
  await tool('edit', { path: 'b.ts' });
  await tool('reqall_remember', { kind: 'work' }, { result: saved({ id: 9, kind: 'work', status: 'resolved', title: 'W' }) });
  await say('Next');
  await idle();
  assert.equal(asked().length, 1, 'saved');
  cleanup();
});

test('subagents get the binding once, and their work counts for the root session', async () => {
  const { out, say, tool, idle, cleanup } = await load({ parents: { child: 's1' } });
  await say('Refactor');
  await say('Do part', 'child');
  await say('And this', 'child');
  const told = out.synthetic.filter((m) => m.sessionID === 'child');
  assert.equal(told.length, 1);
  assert.match(told[0].text, /project_name="acme\/widgets"/);
  await tool('write', { path: 'c.ts' }, { sessionID: 'child' });
  await idle([], 'child');
  assert.equal(out.synthetic.filter((m) => m.sessionID === 'child').length, 1);
  await idle();
  assert.match(out.synthetic.at(-1).text, /c\.ts/);
  cleanup();
});

test('compaction keeps what is owed, and the next prompt restores the context', async () => {
  const { hooks, out, say, tool, cleanup } = await load();
  await say('Implement the exporter');
  await tool('write', { path: 'a.ts' });
  const event = { sessionID: 's1', system: [] };
  await hooks.compaction(event);
  assert.match(event.system[0].text, /project_name="acme\/widgets".*Not saved yet: a\.ts/s);
  await say('Continue with it');
  assert.match(out.synthetic.at(-1).text, /### Procedures/);
  cleanup();
});

test('commands run a skill; /reqall reports status without starting the agent', async () => {
  const { out, say, cleanup } = await load();
  await say('Implement the exporter');
  await out.commands['reqall-review'].execute({ sessionID: 's1', prompt: { text: 'specs' }, delivery: 'steer' });
  assert.equal(out.prompts[0].text, 'Use the reqall-review skill. specs');
  await out.commands.reqall.execute({ sessionID: 's1', prompt: { text: '' }, delivery: 'steer' });
  const status = out.synthetic.at(-1);
  assert.equal(status.resume, false);
  assert.match(status.description, /Signed in.*Project: acme\/widgets.*tools in this session: needs_auth/s);
  cleanup();
});

test('a failure never reaches OpenCode, and a deleted session is forgotten', async (t) => {
  t.mock.method(console, 'error', () => {});
  const down = await load({ reqall: { fail: true } });
  await down.say('Refactor');
  assert.match(down.out.synthetic[0].text, /tell the user that memory was not used/);
  await down.hooks.prompt({ sessionID: 's1', get prompt() { throw new Error('boom'); } });
  assert.equal(console.error.mock.callCount(), 1);
  down.cleanup();
  const { fake, say, tool, idle, out, remove, cleanup } = await load();
  await say('Refactor');
  await tool('write', { path: 'a.ts' });
  await remove('s1');
  assert.equal(fake.named('unsubscribe_project').length, 1);
  await idle();
  assert.equal(out.synthetic.length, 1);
  cleanup();
});

test('package metadata', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['.'], './index.js');
  for (const file of ['src', 'lib', 'skills', 'REQALL.md']) assert.ok(pkg.files.includes(file));
});

test('the key is not sent past the Reqall server the user configured', async () => {
  const { say, out, fake, cleanup } = await load({ env: { REQALL_URL: '' }, mcp: { reqall: { type: 'remote', url: 'https://memory.example.com/mcp' } } });
  await say('Implement x');
  assert.match(out.synthetic[0].text, /has not looked anything up/);
  assert.equal(fake.calls.length, 0);
  cleanup();
});
