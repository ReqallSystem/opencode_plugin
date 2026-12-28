/**
 * What one session still owes to memory: which work happened, which records
 * were written, and which intents have an outcome linked to them.
 *
 * State is a plain JSON object, so a host can keep it in memory or on disk. It
 * holds record ids and titles, file paths and program names: no file contents,
 * command arguments or credentials.
 */
import {
  bindingNote, displayPath, fileContext, payloadOf, pollUpdates, taskContext,
} from './reqall.mjs';

/** What belongs to one project and stays behind when the session turns to another. */
const forProject = () => ({
  projectId: null, workAt: 0, savedAt: 0, wroteAt: 0, work: [],
  askedTurn: 0, askedSeq: 0, askedAt: 0, relinkTurn: 0, intentAskedAt: 0,
  intents: {}, links: [], outcomes: [], files: {},
  contextFor: '', contextTries: 0, shown: [], restore: false, memory: '', pending: '',
});

export function newSession() {
  return { v: 1, project: '', selected: '', turn: 0, seq: 0, seen: {}, written: [], lookups: 0, sub: null, others: {}, ...forProject() };
}

/** Bind the session to a project. What it owes to the one before is kept, apart, for when it is due. */
export function bindProject(state, name) {
  if (state.project === name) return;
  if (state.project) {
    state.others ??= {};
    state.others[state.project] = Object.fromEntries(Object.keys(forProject()).map((key) => [key, state[key]]));
    Object.assign(state, forProject(), state.others[name]);
    delete state.others[name];
    // Projects that are owed nothing go first; the rest only when there are very many.
    const parked = Object.entries(state.others);
    const settled = parked.filter(([, part]) => part.workAt <= part.savedAt && !Object.keys(part.intents).length);
    for (const [old] of [...settled.slice(0, -4), ...parked.slice(0, -50)]) delete state.others[old];
  }
  state.project = name;
}

/** Run `task` as if the session were bound to `name`, one of its projects. Must not await. */
function within(state, name, task) {
  const home = state.project;
  bindProject(state, name);
  try {
    return task();
  } finally {
    bindProject(state, home);
  }
}

// ── telling work from noise ─────────────────────────────────────────────

export function isTrivialPrompt(prompt) {
  const value = String(prompt || '').trim();
  // A Reqall command brings its own instructions.
  if (/^\/\S*reqall\S*$/i.test(value)) return true;
  return !value || /^(hi|hello|hey|thanks|thank you|thx|ok|okay|yes|no|yo|sup|cool|great|nice)[!.?\s]*$/i.test(value);
}

/**
 * The part of a prompt that may select the session's project. A Reqall command's
 * arguments, such as a project to consolidate, are for that one operation.
 */
export function selectionText(prompt) {
  const value = String(prompt || '');
  return /^\s*(?:[/$]\S*reqall|use the reqall[-:]\w+ skill\b)/i.test(value) ? '' : value;
}

const READ_ONLY = /^(ls|dir|pwd|cat|bat|head|tail|less|more|wc|file|stat|tree|find|grep|egrep|rg|fd|ag|which|where|whereis|type|echo|printf|printenv|date|whoami|hostname|uname|id|ps|df|du|sort|uniq|cut|tr|awk|sed|jq|yq|column|nl|diff|cmp|comm|basename|dirname|realpath|readlink|true|false|test|\[|cd|sleep|xxd|strings|md5sum|sha256sum|Get-Content|Get-ChildItem|Select-String)$/i;
const GIT_READ = /^(status|diff|log|show|branch|remote|rev-parse|rev-list|blame|ls-files|ls-tree|fetch|grep|describe|shortlog|reflog|config|cat-file|worktree)$/;
const GIT_ROUTINE = /^(add|commit|push|pull|stash|checkout|switch|tag|merge|rebase|restore)$/;
const GH_ROUTINE = /^(pr|run|issue|repo|release)$/;

/** Split on shell operators outside quotes. Quoted text is blanked, so its contents never look like syntax. */
function segments(command) {
  const bare = String(command || '').replace(/\\\n/g, ' ').replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''");
  return bare.split(/&&|\|\||[;|\n]|&(?![>\d])/).map((part) => part.trim()).filter(Boolean);
}

/** True when a shell command is likely to change something, or to find something out by running it. */
export function isMutatingCommand(command) {
  if (/^\s*node\s[^;&|<>`$()]*reqall-status\.mjs\b[^;&|<>`$()]*$/.test(command)) return false; // the plugin's own report
  return segments(command).some((part) => {
    const redirects = part.replace(/\d?>\s*(&\d|\/dev\/null)|&>\s*\/dev\/null/g, '');
    if (/>/.test(redirects) && !/=>|->/.test(redirects)) return true;
    const words = redirects.split(/\s+/).filter((word, i, all) => !(/^\w+=/.test(word) && all.slice(0, i).every((w) => /^\w+=/.test(w))));
    while (/^(sudo|env|time|command|nice)$/.test(words[0] || '') && words.length > 1) words.shift();
    const program = (words[0] || '').replace(/^.*\//, '');
    if (!program || program === "''") return false;
    if (program === 'git') {
      let i = 1;
      while (words[i]?.startsWith('-')) i += /^(-C|-c)$/.test(words[i]) ? 2 : 1;
      return !(GIT_READ.test(words[i] || '') || GIT_ROUTINE.test(words[i] || ''));
    }
    if (program === 'gh') return !GH_ROUTINE.test(words[1] || '');
    if (program === 'sed') return words.some((w) => /^-[a-z]*i|^--in-place/.test(w));
    if (program === 'find') return words.some((w) => /^-(delete|exec|execdir|ok)$/.test(w));
    return !READ_ONLY.test(program);
  });
}

const EDIT_TOOLS = /^(write|edit|multiedit|patch|apply_?patch|editor|write_to_file|replace_in_file|search_replace|hashline_edit|str_?replace|str_replace_editor|create_file|notebook_?edit|edit_?notebook|insert_content|delete|delete_file)$/i;
const READ_TOOLS = /^(read|read_file|view|open_file)$/i;
const SHELL_TOOLS = /^(bash|shell|exec|execute_command|run_commands?|run_terminal_(command|cmd)|terminal|process)$/i;
const AGENT_TOOLS = /^(task|agent|subagent|spawn_subagent|sessions_spawn)$/i;

/** Flatten the command shapes hosts use (string, JSON string, arrays, {command,args}). */
export function commandsOf(args = {}) {
  const out = [];
  const visit = (value) => {
    if (typeof value === 'string') {
      const s = value.trim();
      if (/^[[{]/.test(s)) {
        try { visit(JSON.parse(s)); return; } catch { /* plain text */ }
      }
      if (s) out.push(s);
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') {
      if (typeof value.command === 'string') out.push([value.command, ...(Array.isArray(value.args) ? value.args : [])].join(' ').trim());
      else visit(value.commands ?? value.cmd ?? value.script);
    }
  };
  visit(args && typeof args === 'object' && !Array.isArray(args) ? (args.commands ?? args.command ?? args.cmd ?? args.script) : args);
  return out;
}

const bareName = (tool) => String(tool || '').replace(/^functions\./, '').trim();

/** The file a read or edit tool names, or ''. */
export function toolPath(args = {}) {
  for (const key of ['filePath', 'file_path', 'path', 'target_file', 'target_notebook', 'notebook_path']) {
    if (typeof args?.[key] === 'string' && args[key].trim()) return args[key].trim();
  }
  const patch = args?.patchText ?? args?.patch ?? args?.input;
  return (typeof patch === 'string' && patch.match(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/m)?.[1]?.trim()) || '';
}

/** 'edit' | 'read' | 'shell' | 'agent' | '' */
export function toolClass(tool) {
  const name = bareName(tool);
  if (EDIT_TOOLS.test(name)) return 'edit';
  if (READ_TOOLS.test(name)) return 'read';
  if (SHELL_TOOLS.test(name)) return 'shell';
  return AGENT_TOOLS.test(name) ? 'agent' : '';
}

// ── reading Reqall results ──────────────────────────────────────────────

const OPS = ['upsert_project', 'upsert_record', 'remember', 'reconcile', 'get_record', 'upsert_link', 'recall', 'search',
  'list_records', 'unfinished', 'implications', 'impact', 'list_links', 'delete_record', 'delete_link', 'sleep_apply',
  'sleep_candidates', 'subscribe_project', 'poll_subscriptions', 'check_project', 'dream_sample', 'project_context'];

/**
 * The Reqall operation behind a host tool call, unwrapping generic MCP
 * callers, or null. `MCP:remember` (no server name) is matched on operations
 * only Reqall has.
 */
export function reqallCall(tool, args = {}) {
  let name = bareName(tool);
  let input = args;
  const wrapped = args && typeof args === 'object' ? args.tool_name ?? args.toolName : undefined;
  if (/^(use_tool|call_tool|mcp)$/i.test(name) || (typeof wrapped === 'string' && wrapped === name)) {
    name = String(wrapped ?? args?.name ?? args?.tool ?? '');
    input = args.tool_input ?? args.toolInput ?? args.arguments ?? args.args ?? args.input ?? {};
    if (typeof input === 'string') {
      try { input = JSON.parse(input); } catch { input = {}; }
    }
  }
  const op = OPS.find((candidate) => new RegExp(`(^|[^a-z])${candidate}$`, 'i').test(name));
  if (!op || !(/reqall/i.test(name) || (/^MCP:/.test(name) && !/^(search)$/.test(op)))) return null;
  return { op, input: input && typeof input === 'object' ? input : {} };
}

const num = (v) => (Number.isInteger(v) ? v : undefined);
const str = (v) => (typeof v === 'string' && v ? v : undefined);
const rows = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const onRecords = (table) => table === undefined || table === 'records';
const CLOSED = new Set(['resolved', 'archived', 'inactive']);

/** Applied implements/blocks links, as stored. Inline results leave out the written record, `self`. */
function linksOf(results, self) {
  const out = [];
  for (const l of rows(results)) {
    if (l.error || !(l.action === 'created' || l.action === 'existing' || l.action === undefined)) continue;
    if (l.relationship !== 'implements' && l.relationship !== 'blocks') continue;
    if (!onRecords(l.source_table) || !onRecords(l.target_table)) continue;
    const near = num(l.source_id) ?? self;
    const far = num(l.target_id);
    const [source, target] = l.source_id === undefined && l.direction === 'incoming' ? [far, near] : [near, far];
    if (source && target && source !== target) out.push({ id: num(l.link?.id) ?? num(l.id), source, target, rel: l.relationship });
  }
  return out;
}

/**
 * Whether a link settles the intent it points at, given what is known of the
 * record it comes from. A record nothing is known of settles nothing.
 */
function settles(rel, { kind, status } = {}) {
  const task = kind === 'todo' || kind === 'issue';
  if (rel === 'blocks') return task && (status === 'open' || status === 'active');
  if (task || kind === 'work' || kind === 'test') return status === 'resolved';
  return ['arch', 'info', 'proc'].includes(kind) && (status === 'resolved' || status === 'active');
}

function see(state, id, fields) {
  const known = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
  state.seen[id] = { ...state.seen[id], ...known };
  const linked = new Set([state, ...Object.values(state.others)].flatMap((part) => part.links).map((l) => String(l.source)));
  for (const key of Object.keys(state.seen).filter((k) => !linked.has(k) && !state.intents[k]).slice(0, -100)) delete state.seen[key];
  if (known.status === 'archived' || known.status === 'inactive') {
    for (const part of [state, ...Object.values(state.others)]) delete part.intents[id];
  }
}

function addLinks(state, links) {
  for (const link of links) {
    state.links = state.links.filter((l) => !(l.source === link.source && l.target === link.target && l.rel === link.rel));
    if (state.intents[link.target]) state.links.push(link);
    for (const other of Object.values(state.others)) {
      if (other.intents[link.target]) other.links = [...other.links.filter((l) => !(l.source === link.source && l.target === link.target && l.rel === link.rel)), link];
    }
  }
}

/**
 * Take in one Reqall call the agent made. A write counts only when its result
 * shows the saved record: a request, an error or an unreadable reply does not.
 */
export function noteReqall(state, { op, input }, output, { failed = false, foreign = false } = {}) {
  const payload = payloadOf(output);
  if (failed || !payload || payload.ok === false) return;
  const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;
  if (op === 'recall' || op === 'search' || op === 'list_records') {
    // Only kind and status, to judge a link from a record this session did not write.
    for (const r of rows(data.results ?? data.records)) if (num(r.id)) see(state, r.id, { kind: str(r.kind), status: str(r.status) });
    return;
  }
  if (op === 'delete_link') {
    forEachProject(state, () => { state.links = state.links.filter((l) => l.id === undefined || l.id !== num(input.id)); });
    return;
  }
  if (op === 'delete_record') {
    const gone = num(input.id);
    forEachProject(state, () => {
      state.links = state.links.filter((l) => l.source !== gone && l.target !== gone);
      state.outcomes = state.outcomes.filter((o) => o.id !== gone);
      if (gone) delete state.intents[gone];
    });
    return;
  }
  if (op === 'reconcile') {
    for (const u of rows(data.status_updates_applied)) {
      if (num(u.id) && (u.action === 'updated' || u.action === 'unchanged')) see(state, u.id, { status: str(u.status) });
    }
    addLinks(state, linksOf(data.links_applied));
    return;
  }
  if (op === 'upsert_link') {
    if (onRecords(input.source_table) && onRecords(input.target_table)) addLinks(state, linksOf([data.link ? { ...data.link, action: undefined } : input]));
    return;
  }
  if (op === 'upsert_project') {
    if (num(data.project?.id) && data.project.name === state.project) state.projectId = data.project.id;
    else if (num(data.project?.id) && state.others[data.project?.name]) state.others[data.project.name].projectId = data.project.id;
    return;
  }
  if (op !== 'remember' && op !== 'upsert_record' && op !== 'get_record') return;
  const record = data.record;
  const id = num(record?.id);
  if (!id) return;
  const written = op !== 'get_record';
  const kind = str(record.kind) ?? (written ? str(input.kind) : undefined);
  const status = str(record.status) ?? (written ? str(input.status) : undefined);
  const title = (str(record.title) ?? str(input.title) ?? `record ${id}`).slice(0, 160);
  if (written) {
    state.written = [...new Set([...state.written, id])].slice(-200);
    const name = projectOf(state, input, record);
    if (name) {
      within(state, name, () => {
        state.wroteAt = ++state.seq;
        if ((kind === 'spec' || kind === 'arch') && !CLOSED.has(status)) {
          state.intents[id] = { kind, title, seq: state.intents[id]?.seq ?? ++state.seq };
        } else if (kind !== 'dream' && kind !== 'spec') {
          // Only the session itself knows all it did; a delegated agent's record is kept but does not cover it.
          // Nor does something still to be done: it says what is missing, not what happened.
          if (!foreign && !((kind === 'todo' || kind === 'issue') && status === 'open')) state.savedAt = ++state.seq;
          state.outcomes = [...state.outcomes.filter((o) => o.id !== id), { id, kind, title }].slice(-20);
        }
      });
    }
  }
  see(state, id, { kind, status });
  if (written) addLinks(state, linksOf(data.links, id));
}

function forEachProject(state, task) {
  for (const name of [state.project, ...Object.keys(state.others)]) within(state, name, task);
}

/** Which of the session's projects a written record belongs to; '' for one it is not working in, such as `.user`. */
function projectOf(state, input, record) {
  const known = [[state.project, state.projectId], ...Object.entries(state.others).map(([name, o]) => [name, o.projectId])];
  const id = num(record.project_id) ?? num(input.project_id);
  const byId = id && known.find(([, projectId]) => projectId === id);
  if (byId) return byId[0];
  const name = str(record.project_name) ?? str(input.project_name);
  if (name) return known.some(([other]) => other === name) ? name : '';
  // An id nothing is known of may be any project's, so it covers nothing here.
  return id ? '' : state.project;
}

/**
 * Take over what a delegated agent's own session gathered (F13), for hosts that
 * show its calls under a session of its own.
 */
export function adopt(state, child) {
  if (child.work.length) {
    if (state.savedAt >= state.workAt) state.work = [];
    state.workAt = ++state.seq;
    state.work = [...new Set([...state.work, ...child.work])].slice(-12);
  }
  state.written = [...new Set([...state.written, ...child.written])].slice(-200);
  state.outcomes = [...state.outcomes, ...child.outcomes.filter((c) => !state.outcomes.some((o) => o.id === c.id))].slice(-20);
  for (const [id, known] of Object.entries(child.seen)) see(state, id, known);
  for (const [id, intent] of Object.entries(child.intents)) state.intents[id] ??= { ...intent, seq: child.workAt > intent.seq ? 0 : ++state.seq };
  addLinks(state, child.links);
}

/**
 * Take in one tool call that is not Reqall's. Returns true when it counts as
 * work. `countAgents` is for hosts whose delegated agents' own calls go unseen.
 */
export function noteWork(state, tool, args = {}, { failed = false, countAgents = false } = {}) {
  const type = toolClass(tool);
  let label = '';
  if (type === 'edit' && !failed) label = toolPath(args) || 'an edit';
  else if (type === 'shell') {
    const command = commandsOf(args).find(isMutatingCommand);
    if (command) label = `${(segments(command).find((part) => isMutatingCommand(part)) || command).replace(/^(\w+=\S+\s+)+/, '').split(/\s+/)[0].replace(/^.*\//, '')} command`;
  } else if (type === 'agent' && !failed && countAgents) label = 'delegated agent';
  if (!label) return false;
  if (state.savedAt >= state.workAt) state.work = [];
  state.workAt = ++state.seq;
  state.work = [...new Set([...state.work, label.slice(0, 200)])].slice(-12);
  return true;
}

// ── what is owed ────────────────────────────────────────────────────────

export function pending(state) {
  const settled = new Set(state.links.filter((l) => settles(l.rel, state.seen[l.source])).map((l) => l.target));
  return {
    work: state.workAt > state.savedAt,
    // Intent agreed but not started yet owes nothing.
    intents: Object.entries(state.intents).map(([id, i]) => ({ id: Number(id), ...i }))
      .filter((i) => !settled.has(i.id) && state.workAt > i.seq),
  };
}

/** Projects the session turned away from while something was still owed to them. */
function owedElsewhere(state) {
  return Object.keys(state.others).filter((name) => within(state, name, () => {
    const owed = pending(state);
    return owed.work || owed.intents.length > 0;
  }));
}

const listIntents = (intents) => intents.map((i) => `#${i.id} ${i.kind} "${i.title}"`).join('; ');

/**
 * Decide whether to ask the agent to save now (F10). At most once per stretch
 * of work and per `intervalMin`, plus one follow-up in the same turn when the
 * agent saved something but left an intent unlinked. Returns the request or ''.
 */
export function saveRequest(state, options = {}) {
  const own = requestFor(state, options);
  if (own) return own;
  // Work left behind in a project the session has since turned away from.
  for (const name of Object.keys(state.others)) {
    const request = within(state, name, () => requestFor(state, options));
    if (request) return request;
  }
  return '';
}

function requestFor(state, {
  label = '', intervalMin = 30, now = Date.now(), skills = (name) => `reqall-${name}`,
} = {}) {
  const owed = pending(state);
  if (!owed.work && !owed.intents.length) return '';
  if (state.askedTurn === state.turn && state.askedAt) {
    if (state.relinkTurn === state.turn || !owed.intents.length || state.wroteAt <= state.askedSeq) return '';
    state.relinkTurn = state.turn;
    return `[reqall] A record was saved, but no finished outcome that the plugin could confirm is linked to ${listIntents(owed.intents)}. Link the finished record to it `
      + '(reconcile with links [{source_id, target_id, relationship: "implements"}], or upsert_link on an older server), or save an open todo that '
      + 'blocks it and says what is missing. An active work record is progress, not an outcome. If nothing was done toward it, say so and finish.';
  }
  if (state.workAt <= state.askedSeq) return ''; // The agent already answered for this work.
  if (state.askedAt && now - state.askedAt < intervalMin * 60_000) return '';
  state.askedTurn = state.turn;
  state.askedAt = now;
  state.askedSeq = ++state.seq;
  return [
    `[reqall] This session has work that memory does not cover yet${state.work.length ? ` (${state.work.slice(0, 6).join(', ')})` : ''}.`,
    `Run ${skills('persist')} with project_name="${state.project}" before finishing: update a matching record or create one per distinct item, with links.`,
    label ? `Pass session_id="${label}" on writes whose schema lists it.` : '',
    state.outcomes.length ? `Already written this session: ${state.outcomes.slice(-6).map((o) => `#${o.id} ${o.kind} "${o.title}"`).join('; ')}. Update these rather than writing them twice.` : '',
    owed.intents.length ? `Intent still to reconcile: ${listIntents(owed.intents)}.` : '',
    'Reading, searching and routine Git steps are not work. If nothing merits a record, say "Nothing to persist." and finish. Say something was saved only if its write succeeded.',
  ].filter(Boolean).join(' ');
}

/** What must outlive compaction (F12). Names, ids and what is unsaved. */
export function carryOver(state, label = '') {
  if (!state.project) return '';
  const owed = pending(state);
  return [
    `[reqall] Keep across compaction: project_name="${state.project}"${label ? `, session label "${label}"` : ''}.`,
    Object.keys(state.intents).length ? `Intent of this session: ${listIntents(Object.entries(state.intents).map(([id, i]) => ({ id, ...i })))}.` : '',
    state.outcomes.length ? `Already saved: ${state.outcomes.slice(-8).map((o) => `#${o.id} ${o.kind}`).join(', ')}.` : '',
    owed.work ? `Not saved yet: ${state.work.join(', ') || 'recent work'}. Keep what was done, decided and found in enough detail to record it.` : '',
    owedElsewhere(state).length ? `Also not saved yet, for other projects: ${owedElsewhere(state).join(', ')}.` : '',
  ].filter(Boolean).join(' ');
}

/** Ask for intent on task-shaped prompts, at most every `intervalMin` minutes (F6, R11). */
export function intentRequest(state, prompt, {
  intervalMin = 15, now = Date.now(), skills = (name) => `reqall-${name}`,
} = {}) {
  if (!/\b(add|build|implement|create|make|change|update|refactor|migrate|replace|remove|rewrite|support|introduce|design|port|convert|go ahead|proceed|do it|approved?)\b/i.test(String(prompt || ''))) return '';
  if (state.intentAskedAt && now - state.intentAskedAt < intervalMin * 60_000) return '';
  state.intentAskedAt = now;
  return `[reqall] If this prompt agrees new behavior or a structural decision, run ${skills('intend')} with project_name="${state.project}" before the first edit. Skip it for questions, chores and routine fixes.`;
}

/** Whether to look this file up now (F5): once per interval, and at most `perTurn` files a turn. */
export function dueFile(state, path, { intervalMin = 30, perTurn = 8, now = Date.now() } = {}) {
  if (!path || state.lookups >= perTurn) return false;
  if (state.files[path] !== undefined && now - state.files[path] < intervalMin * 60_000) return false;
  delete state.files[path];
  state.files[path] = now;
  state.lookups += 1;
  for (const old of Object.keys(state.files).slice(0, -200)) delete state.files[old];
  return true;
}

/** Start a turn. */
export function beginTurn(state) {
  state.turn += 1;
  state.lookups = 0;
}

/** Plain-language status (F3). */
export function statusText(state, { host, label, configured, reachable, settings, url }) {
  const owed = pending(state);
  const signIn = !configured
    ? `The plugin has no REQALL_API_KEY for this server (a self-hosted one needs REQALL_URL set as well), so it cannot look things up itself. The agent's Reqall tools use ${host}'s own sign-in, which the plugin cannot see.`
    : reachable ? `Signed in to ${url} with REQALL_API_KEY.` : `REQALL_API_KEY is set, but ${url} could not be reached or refused it.`;
  return [
    signIn,
    `Project: ${state.project || '(not bound yet)'}${state.projectId ? ` (id ${state.projectId})` : ''}`,
    `Session label: ${label || '(none)'}`,
    `Memory this session: ${state.memory || 'nothing looked up yet'}`,
    `Unsaved work: ${owed.work ? state.work.join(', ') || 'yes' : 'none that the plugin has seen'}`,
    ...(owedElsewhere(state).length ? [`Unsaved work in other projects: ${owedElsewhere(state).join(', ')}`] : []),
    `Intent to reconcile: ${owed.intents.length ? listIntents(owed.intents) : 'none'}`,
    `Saved this session: ${state.outcomes.length ? state.outcomes.map((o) => `#${o.id} ${o.kind}`).join(', ') : 'nothing yet'}`,
    `Automatic context: ${settings.autoContext}; save requests: ${settings.autoPersist}${settings.autoPersist === 'off' ? '' : ` (at most every ${settings.persistInterval} min)`}`,
  ].join('\n');
}

// ── one turn ────────────────────────────────────────────────────────────

/**
 * Everything to put in front of a prompt (F4, F6, F12, F14): the binding, what
 * must survive compaction, changes made elsewhere, recall and the intent
 * reminder. The first turn, a new project and a restored session get the full
 * context; later turns only what is new. Returns '' for trivial prompts.
 */
export async function turnContext(client, state, {
  prompt, label, host, settings, skills = (name) => `reqall-${name}`, signal,
}) {
  if (settings.autoContext === 'off' || isTrivialPrompt(prompt)) return '';
  const full = state.restore || state.contextFor !== state.project;
  const parts = [bindingNote(state.project, label, host, skills)];
  if (state.restore) parts.push(carryOver(state, label));
  if (settings.autoContext === 'inject' && client.configured) {
    if (full) state.shown = [];
    if (state.projectId && settings.subscriptions !== 'off') {
      const updates = await pollUpdates(client, {
        projectName: state.project, projectId: state.projectId, label, sub: state.sub,
        written: state.written, intervalMin: settings.pollInterval, signal,
      });
      state.sub = updates.sub;
      parts.push(updates.text);
    }
    const context = await taskContext(client, {
      projectName: state.project, query: prompt, label, full, projectId: state.projectId, shown: state.shown,
      contextLimit: settings.contextLimit, openLimit: settings.openLimit, signal,
    });
    state.memory = context.ok ? 'read' : 'could not be read';
    if (context.ok) {
      state.projectId = context.projectId ?? state.projectId;
      state.shown = [...new Set([...state.shown, ...context.ids])].slice(-200);
      if (settings.subscriptions !== 'off' && !state.sub && state.projectId) {
        state.sub = (await pollUpdates(client, { projectName: state.project, projectId: state.projectId, label, sub: null, signal })).sub;
      }
      if (state.sub && full) parts.push('[reqall] The plugin polls this project for updates; do not subscribe or poll yourself.');
      // A part that could not be read is tried again with the next prompts, a few times.
      state.contextTries = context.complete ? 0 : state.contextTries + 1;
      if (context.complete || state.contextTries >= 3) {
        state.contextFor = state.project;
        state.restore = false;
      }
    }
    parts.push(context.text);
  } else if (full) {
    parts.push(`[reqall] The plugin has not looked anything up${client.configured ? '' : ' (it has no REQALL_API_KEY for this server; your Reqall tools use the host\'s sign-in)'}. Run ${skills('context')} before non-trivial work.`);
    state.contextFor = state.project;
    state.restore = false;
  }
  parts.push(intentRequest(state, prompt, { intervalMin: settings.intentInterval, skills }));
  return parts.filter(Boolean).join('\n\n');
}

/**
 * Bring back what `turnContext` learned from a copy of the state, for hosts that
 * must not hold a lock while it waits for the server. False when the session has
 * moved on to another prompt or project: the context found is then not for it.
 */
export function mergeTurn(state, copy) {
  if (state.project !== copy.project || state.turn !== copy.turn) return false;
  for (const key of ['projectId', 'contextFor', 'contextTries', 'shown', 'restore', 'memory', 'intentAskedAt', 'sub']) state[key] = copy[key];
  return true;
}

/** Note for a delegated agent (F13). */
export function delegateNote(state, label, host) {
  return `[reqall] You work for a session bound to project_name="${state.project}". Use that exact project for any Reqall call`
    + `${label ? `, and pass session_id="${label}" on writes whose schema lists it` : ''}. `
    + `The ${host} session that started you saves the work: finish by reporting what you changed, decided and found, including failed attempts, and the id of any record you wrote.`;
}

/** Per-file note (F5), or a reminder once a turn when the plugin cannot look it up. '' when nothing is due. */
export async function fileNote(client, state, path, { cwd, settings, signal }) {
  if (!path || settings.autoContext === 'off' || !state.project) return '';
  if (settings.autoContext === 'inject' && client.configured) {
    if (!dueFile(state, displayPath(path, cwd), { intervalMin: settings.fileInterval })) return '';
    return (await fileContext(client, { projectName: state.project, path, cwd, signal })).text;
  }
  if (state.lookups > 0 || !dueFile(state, '*', { intervalMin: settings.fileInterval })) return '';
  return `[reqall] Before changing a file, call search with its path (project_name="${state.project}", include_body and max_body_chars when listed), and implications on a spec or arch record it finds.`;
}
