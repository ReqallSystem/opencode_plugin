/**
 * Reqall for OpenCode 1 (`server()` returning hooks), 1.18.29 and later.
 *
 * - config: the `reqall` MCP server, skills, instructions and /reqall-*
 *   commands (user settings win)
 * - chat.message: binding, recall and updates as a synthetic text part
 * - tool.execute.after: a note about each file on its first read or edit, and
 *   tracking of unsaved work and of what Reqall's results prove was saved
 * - session idle: a follow-up asking for a save
 * - experimental.session.compacting: keeps binding, intents and unsaved work
 */
import { randomBytes } from 'node:crypto';
import { endSubscription } from '../lib/reqall.mjs';
import { beginTurn, carryOver, delegateNote, fileNote, saveRequest, toolClass, toolPath, turnContext } from '../lib/session.mjs';
import { COMMANDS, HOST, INSTRUCTIONS, MARK, SKILLS_DIR, commandPrompt, createRuntime } from './common.js';

// Same layout as OpenCode's ascending identifiers: prefix_<6-byte time+counter><14 base62>.
let lastMs = 0;
let counter = 0;
export function partId() {
  const now = Date.now();
  if (now !== lastMs) {
    lastMs = now;
    counter = 0;
  }
  counter += 1;
  const value = BigInt(now) * 0x1000n + BigInt(counter);
  const time = Buffer.alloc(6);
  for (let i = 0; i < 6; i += 1) time[i] = Number((value >> BigInt(40 - 8 * i)) & 0xffn);
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const rand = [...randomBytes(14)].map((b) => chars[b % 62]).join('');
  return `prt_${time.toString('hex')}${rand}`;
}

export function createServer({ env = process.env, fetch } = {}) {
  return async function server(input = {}, options = {}) {
    const rt = createRuntime({ env, fetch, options: options ?? {}, cwd: input.directory || input.worktree || process.cwd() });
    const { client, settings, sessions } = rt;
    const parents = new Map();
    const senders = new Map(); // session → { agent, model } of its last prompt
    const rootOf = (id) => {
      let root = id;
      for (let i = 0; i < 10 && parents.has(root); i += 1) root = parents.get(root);
      return root;
    };

    async function askToSave(sessionID) {
      const state = sessions.get(sessionID);
      if (!state?.project || parents.has(sessionID) || settings.autoPersist === 'off') return;
      const text = saveRequest(state, { label: rt.label(sessionID), intervalMin: settings.persistInterval });
      if (!text) return;
      const body = { parts: [{ type: 'text', text }], ...senders.get(sessionID), ...(settings.autoPersist === 'reminder' ? { noReply: true } : {}) };
      try {
        await input.client?.session?.promptAsync?.({ path: { id: sessionID }, body });
      } catch { /* fail open */ }
    }

    return {
      async config(cfg) {
        if (!cfg || typeof cfg !== 'object') return;
        rt.checkServer(cfg.mcp?.reqall);
        if (rt.wantsMcp) {
          cfg.mcp ??= {};
          cfg.mcp.reqall ??= { ...rt.mcpServer, enabled: true };
        }
        cfg.skills ??= {};
        cfg.skills.paths = [...new Set([...(cfg.skills.paths ?? []), SKILLS_DIR])];
        if (rt.wantsInstructions) cfg.instructions = [...new Set([...(cfg.instructions ?? []), INSTRUCTIONS])];
        cfg.command ??= {};
        for (const { name, description } of COMMANDS) cfg.command[name] ??= { template: commandPrompt(name, '$ARGUMENTS'), description };
      },

      async event({ event } = {}) {
        const props = event?.properties || {};
        if (event?.type === 'session.created' && props.info?.parentID) parents.set(props.info.id, props.info.parentID);
        else if (event?.type === 'session.deleted') {
          const id = props.info?.id;
          const state = sessions.get(id);
          for (const map of [sessions, parents, senders]) map.delete(id);
          if (state) await endSubscription(client, { sub: state.sub, label: rt.label(id), signal: AbortSignal.timeout(2_000) });
        } else if (event?.type === 'session.idle' || (event?.type === 'session.status' && props.status?.type === 'idle')) {
          await askToSave(props.sessionID);
        }
      },

      async 'chat.message'(info = {}, output = {}) {
        const { sessionID } = info;
        if (!sessionID) return;
        const parts = Array.isArray(output.parts) ? output.parts : [];
        const text = parts.filter((p) => p?.type === 'text' && !p.synthetic && typeof p.text === 'string').map((p) => p.text).join('\n').trim();
        if (!text || text.startsWith(MARK)) return;
        const root = rootOf(sessionID);
        const state = rt.session(root);
        let note;
        if (root !== sessionID) {
          if (!state.project) rt.bind(state, '');
          note = delegateNote(state, rt.label(root), HOST);
        } else {
          const { agent, model } = info;
          senders.set(sessionID, {
            ...(agent ? { agent } : {}),
            ...(model?.providerID && model?.modelID ? { model: { providerID: model.providerID, modelID: model.modelID } } : {}),
          });
          beginTurn(state);
          rt.bind(state, text);
          note = await turnContext(client, state, {
            prompt: text, label: rt.label(root), host: HOST, settings, signal: AbortSignal.timeout(15_000),
          });
        }
        if (note) parts.push({ id: partId(), sessionID, messageID: output.message?.id ?? info.messageID, type: 'text', synthetic: true, text: note });
      },

      async 'tool.execute.after'(info = {}, output = {}) {
        const { sessionID, tool, args = {} } = info;
        if (!sessionID) return;
        const root = rootOf(sessionID);
        rt.track(root, sessionID, tool, args, output, Boolean(output?.metadata?.error));
        const state = sessions.get(root);
        if (!state || !['read', 'edit'].includes(toolClass(tool)) || typeof output?.output !== 'string') return;
        const note = await fileNote(client, state, toolPath(args), { cwd: rt.cwd, settings, signal: AbortSignal.timeout(6_000) });
        if (note) output.output += `\n\n${note}`;
      },

      async 'experimental.session.compacting'(info = {}, output = {}) {
        const state = sessions.get(info.sessionID);
        if (!state?.project || !Array.isArray(output.context)) return;
        output.context.push(carryOver(state, rt.label(info.sessionID)));
        state.restore = true;
      },
    };
  };
}
