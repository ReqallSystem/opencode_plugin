/** What the OpenCode 1 and OpenCode 2 plugins share. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractProjectHint, resolveProjectBinding } from '../lib/project-policy.mjs';
import { ReqallClient, checkServer, readSettings, resolveApiKey, resolveApiUrl, sessionLabel } from '../lib/reqall.mjs';
import { bindProject, newSession, noteReqall, noteWork, reqallCall, selectionText, statusText } from '../lib/session.mjs';

export const HOST = 'OpenCode';
export const MARK = '[reqall]';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SKILLS_DIR = join(ROOT, 'skills');
export const INSTRUCTIONS = join(ROOT, 'REQALL.md');

const WORKFLOWS = {
  context: 'Load Reqall project context',
  intend: 'Record agreed intent before editing',
  document: 'Record one item in Reqall',
  persist: 'Save this session\'s work to Reqall',
  triage: 'Triage issues into Reqall records',
  review: 'Review open Reqall records',
  check: 'Find missing links and specs that look finished',
  sleep: 'Consolidate Reqall memory',
  dream: 'Generate ideas from project memory',
};
export const COMMANDS = Object.entries(WORKFLOWS).map(([name, description]) => ({ name: `reqall-${name}`, description }));
export const commandPrompt = (name, args) => `Use the ${name} skill. ${args}`.trim();

/** The bundled skills, as { id, description, userOnly, path, content }. */
export function readSkills() {
  return COMMANDS.map(({ name }) => {
    const path = join(SKILLS_DIR, name, 'SKILL.md');
    const [, front, content] = readFileSync(path, 'utf8').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
    return {
      id: name, path, content: content.trim(),
      description: front.match(/^description: (.*)$/m)[1].replace(/^(["'])(.*)\1$/, '$2'),
      userOnly: /^disable-model-invocation: true$/m.test(front),
    };
  });
}

/** Per-instance state both API versions work on. */
export function createRuntime({ env: hostEnv, fetch, options = {}, cwd }) {
  const env = { ...hostEnv };
  const client = new ReqallClient({ env, ...(fetch ? { fetch } : {}) });
  const settings = readSettings(env, options);
  const sessions = new Map();
  const key = resolveApiKey(env);
  return {
    client,
    settings,
    sessions,
    cwd,
    wantsMcp: options.mcp !== false && env.REQALL_OPENCODE_MCP !== 'off',
    wantsInstructions: options.instructions !== false,
    mcpServer: {
      type: 'remote', url: `${resolveApiUrl(env)}/mcp`, ...(key ? { headers: { Authorization: `Bearer ${key}` }, oauth: false } : {}),
    },
    /** Keep the key from going anywhere but the user's own `reqall` server, when there is one. */
    checkServer: (server) => checkServer(env, server?.url),
    label: (id) => sessionLabel('opencode', id),
    session(id) {
      if (!sessions.has(id)) sessions.set(id, newSession());
      return sessions.get(id);
    },
    bind(state, prompt) {
      const chosen = selectionText(prompt);
      state.selected = extractProjectHint(chosen) || state.selected;
      bindProject(state, resolveProjectBinding(cwd, env, chosen, state.selected).name);
    },
    /** Take in a finished tool call for the session that owns it. */
    track(root, id, tool, args, output, failed) {
      const state = sessions.get(root);
      if (!state) return;
      const call = reqallCall(tool, args);
      if (call) noteReqall(state, call, output, { failed, foreign: root !== id });
      else noteWork(state, tool, args, { failed });
    },
    async status(id) {
      const reachable = await client.check({ signal: AbortSignal.timeout(5_000) });
      return statusText(sessions.get(id) ?? newSession(), {
        host: HOST, label: this.label(id), configured: client.configured, reachable, settings, url: resolveApiUrl(env),
      });
    },
  };
}
