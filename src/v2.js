/**
 * Reqall for OpenCode 2 (`setup(ctx)`).
 *
 * - MCP server, skills, /reqall-* commands and the /reqall status command
 * - prompt: binding, recall and updates, as a synthetic message ahead of it
 * - tool execute.after: a note about each file on its first read or edit, and
 *   tracking of unsaved work and of what Reqall's results prove was saved
 * - experimental.idle: a save request before the session goes idle
 * - compaction: keeps binding, intents and unsaved work
 *
 * Every hook fails open: an error here never stops a prompt or a tool.
 */
import { readFileSync } from 'node:fs';
import { endSubscription } from '../lib/reqall.mjs';
import { beginTurn, carryOver, delegateNote, fileNote, saveRequest, toolClass, toolPath, turnContext } from '../lib/session.mjs';
import { COMMANDS, HOST, INSTRUCTIONS, MARK, commandPrompt, createRuntime, readSkills } from './common.js';

/** Add text to a tool result, whichever content shape it has. */
export function appendText(result, text) {
  const { content } = result;
  if (Array.isArray(content)) return { ...result, content: [...content, { type: 'text', text }] };
  return { ...result, content: content ? `${content}\n\n${text}` : text };
}

export function createSetup({ env = process.env, fetch } = {}) {
  return async function setup(ctx) {
    const rt = createRuntime({ env, fetch, options: ctx.options ?? {}, cwd: ctx.location.directory });
    const { client, settings, sessions } = rt;
    const roots = new Map(); // session → the root session it works for
    const quietly = (handler) => async (event) => {
      try {
        await handler(event);
      } catch (error) {
        console.error(`${MARK} ${error?.message ?? error}`);
      }
    };

    async function rootOf(id) {
      if (roots.has(id)) return roots.get(id);
      let root = id;
      for (let i = 0; i < 10; i += 1) {
        const parent = (await ctx.session.get({ sessionID: root }).catch(() => undefined))?.parentID;
        if (!parent) break;
        root = parent;
      }
      roots.set(id, root);
      return root;
    }

    await ctx.mcp.transform((editor) => {
      const own = editor.get('reqall');
      if (own) rt.checkServer(own);
      else if (rt.wantsMcp) editor.set('reqall', rt.mcpServer);
    });
    const skills = readSkills();
    await ctx.skill.transform((editor) => {
      for (const { id, description, path, content, userOnly } of skills) {
        if (!editor.get(id)) editor.add({ id, name: id, description, path, content, ...(userOnly ? { autoinvoke: false } : {}) });
      }
    });
    await ctx.command.transform((editor) => {
      for (const { name, description } of COMMANDS) {
        editor.add({
          name,
          description,
          execute: async ({ sessionID, prompt, delivery }) => {
            await ctx.session.prompt({ ...prompt, sessionID, text: commandPrompt(name, prompt.text ?? ''), delivery });
          },
        });
      }
      editor.add({
        name: 'reqall',
        description: 'Reqall status: sign-in, project, and work waiting to be saved',
        execute: async ({ sessionID }) => {
          const server = (await ctx.mcp.list().catch(() => undefined))?.data?.find((s) => s.name === 'reqall');
          const connection = server ? `\nReqall tools in this session: ${server.status?.status ?? 'unknown'}` : '';
          const text = `${await rt.status(await rootOf(sessionID))}${connection}`;
          await ctx.session.synthetic({ sessionID, text: `${MARK} Status, shown because the user asked:\n${text}`, description: text, resume: false });
        },
      });
    });

    if (rt.wantsInstructions) {
      const guidance = readFileSync(INSTRUCTIONS, 'utf8').trim();
      await ctx.session.hook('context', (event) => { event.system.push({ type: 'text', text: guidance }); });
    }

    await ctx.session.hook('prompt', quietly(async (event) => {
      const { sessionID, delivery } = event;
      const text = String(event.prompt?.text ?? '').trim();
      if (!text || text.startsWith(MARK)) return;
      const root = await rootOf(sessionID);
      const state = rt.session(root);
      let note;
      if (root !== sessionID) {
        if (roots.get(`told:${sessionID}`)) return;
        roots.set(`told:${sessionID}`, root);
        if (!state.project) rt.bind(state, '');
        note = delegateNote(state, rt.label(root), HOST);
      } else {
        beginTurn(state);
        rt.bind(state, text);
        note = await turnContext(client, state, {
          prompt: text, label: rt.label(root), host: HOST, settings, signal: AbortSignal.timeout(15_000),
        });
      }
      if (note) await ctx.session.synthetic({ sessionID, text: note, description: 'Reqall context', delivery, resume: false });
    }));

    await ctx.tool.hook('execute.after', quietly(async (event) => {
      const { sessionID, tool, input } = event;
      const failed = event.status === 'error';
      const root = await rootOf(sessionID);
      rt.track(root, sessionID, tool, input, failed ? undefined : event.result, failed);
      const state = sessions.get(root);
      if (failed || !state || !['read', 'edit'].includes(toolClass(tool))) return;
      const note = await fileNote(client, state, toolPath(input), { cwd: rt.cwd, settings, signal: AbortSignal.timeout(6_000) });
      if (note) event.result = appendText(event.result, note);
    }));

    await ctx.session.hook('experimental.idle', quietly(async ({ sessionID, background = [] }) => {
      const state = sessions.get(sessionID);
      if (!state?.project || settings.autoPersist === 'off') return;
      if (background.some((job) => job.sessionID === sessionID && job.kind === 'subagent')) return; // it reports back first
      const text = saveRequest(state, { label: rt.label(sessionID), intervalMin: settings.persistInterval });
      if (text) await ctx.session.synthetic({ sessionID, text, description: 'Reqall: save this session\'s work' });
    }));

    await ctx.session.hook('compaction', quietly(async (event) => {
      const state = sessions.get(event.sessionID);
      if (!state?.project) return;
      event.system.push({ type: 'text', text: carryOver(state, rt.label(event.sessionID)) });
      state.restore = true; // the next prompt gets the full context again
    }));

    const controller = new AbortController();
    void (async () => {
      for await (const event of ctx.event.subscribe({ types: ['session.deleted'], signal: controller.signal })) {
        const id = event.data?.sessionID;
        const state = sessions.get(id);
        sessions.delete(id);
        roots.delete(id);
        roots.delete(`told:${id}`);
        if (state) await endSubscription(client, { sub: state.sub, label: rt.label(id), signal: AbortSignal.timeout(2_000) });
      }
    })().catch(() => {});
    return () => controller.abort();
  };
}
