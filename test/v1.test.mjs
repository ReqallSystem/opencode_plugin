import assert from 'node:assert/strict';
import test from 'node:test';
import { INSTRUCTIONS, SKILLS_DIR } from '../src/common.js';
import { createServer, partId } from '../src/v1.js';
import { fakeReqall, saved, testEnv } from './fake-reqall.mjs';

async function load(options = {}, env = {}) {
  const fake = fakeReqall();
  const prompts = [];
  const client = { session: { promptAsync: async (request) => { prompts.push(request); } } };
  const hooks = await createServer({ env: testEnv(env), fetch: fake.fetch })({ client, directory: '/tmp', worktree: '/tmp' }, options);
  return {
    hooks, fake, prompts,
    async say(text, sessionID = 'ses_1') {
      const output = { message: { id: 'msg_1' }, parts: [{ id: 'prt_0', type: 'text', text }] };
      await hooks['chat.message']({ sessionID, agent: 'build', model: { providerID: 'p', modelID: 'm' }, messageID: 'msg_1' }, output);
      return output.parts;
    },
    async tool(tool, args, output = { output: 'ok' }, sessionID = 'ses_1') {
      await hooks['tool.execute.after']({ sessionID, tool, args }, output);
      return output;
    },
    idle: (sessionID = 'ses_1') => hooks.event({ event: { type: 'session.idle', properties: { sessionID } } }),
  };
}

test('part ids are ascending and OpenCode-shaped', () => {
  const [a, b] = [partId(), partId()];
  assert.match(a, /^prt_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  assert.ok(b > a);
});

test('config adds MCP, skills, instructions and commands without overriding the user', async () => {
  const { hooks } = await load();
  const cfg = { command: { 'reqall-persist': { template: 'mine' } } };
  await hooks.config(cfg);
  assert.deepEqual(cfg.mcp.reqall, {
    type: 'remote', url: 'https://reqall.test/mcp', enabled: true, headers: { Authorization: 'Bearer rq_test' }, oauth: false,
  });
  assert.deepEqual(cfg.skills.paths, [SKILLS_DIR]);
  assert.deepEqual(cfg.instructions, [INSTRUCTIONS]);
  assert.equal(cfg.command['reqall-persist'].template, 'mine');
  assert.equal(cfg.command['reqall-dream'].template, 'Use the reqall-dream skill. $ARGUMENTS');
  const user = { mcp: { reqall: { url: 'https://mine' } } };
  await hooks.config(user);
  await hooks.config(user);
  assert.equal(user.mcp.reqall.url, 'https://mine');
  assert.equal(user.skills.paths.length, 1, 'idempotent');
  const oauth = {};
  await (await load({}, { REQALL_API_KEY: '' })).hooks.config(oauth);
  assert.deepEqual(oauth.mcp.reqall, { type: 'remote', url: 'https://reqall.test/mcp', enabled: true });
});

test('context is a synthetic part, and only on prompts that need it', async () => {
  const { say } = await load();
  assert.equal((await say('thanks')).length, 1);
  assert.equal((await say('[reqall] This session has work')).length, 1);
  const [, part] = await say('Add CSV export to widgets');
  assert.equal(part.synthetic, true);
  assert.equal(part.messageID, 'msg_1');
  assert.match(part.text, /session_id="opencode:[0-9a-f]{32}".*#7 spec\/open/s);
});

test('file notes, save follow-up and subagent work', async () => {
  const { hooks, prompts, say, tool, idle } = await load();
  await say('Refactor the exporter');
  assert.match((await tool('read', { filePath: '/tmp/src/export.ts' })).output, /Records about src\/export\.ts/);
  await tool('bash', { command: 'git commit -am x && git push' });
  await idle();
  assert.equal(prompts.length, 0);
  await hooks.event({ event: { type: 'session.created', properties: { info: { id: 'child', parentID: 'ses_1' } } } });
  assert.match((await say('Do part', 'child'))[1].text, /project_name="acme\/widgets"/);
  await tool('edit', { filePath: '/tmp/a.ts' }, { output: 'ok' }, 'child');
  await idle('child');
  assert.equal(prompts.length, 0);
  await idle();
  await idle();
  assert.equal(prompts.length, 1);
  assert.deepEqual([prompts[0].path.id, prompts[0].body.agent, prompts[0].body.model.modelID], ['ses_1', 'build', 'm']);
  assert.match(prompts[0].body.parts[0].text, /^\[reqall\].*reqall-persist/s);
});

test('a proven save clears the work; reminder mode does not start a turn', async () => {
  const { prompts, say, tool, idle } = await load({ autoPersist: 'reminder' });
  await say('Refactor');
  await tool('edit', { filePath: 'a.ts' });
  await tool('reqall_remember', { kind: 'work' }, { output: saved({ id: 9, kind: 'work', status: 'resolved' }).content[0].text });
  await idle();
  assert.equal(prompts.length, 0);
  await tool('bash', { command: 'npm run build' });
  await idle();
  assert.equal(prompts[0].body.noReply, true);
});

test('compaction keeps the binding and unsaved work', async () => {
  const { hooks, say, tool } = await load();
  await say('Implement the exporter');
  await tool('write', { filePath: 'a.ts' });
  const output = { context: [] };
  await hooks['experimental.session.compacting']({ sessionID: 'ses_1' }, output);
  assert.match(output.context[0], /project_name="acme\/widgets".*a\.ts/s);
});
