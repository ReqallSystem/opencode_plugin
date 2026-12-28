# Reqall OpenCode Plugin

Persistent semantic project memory for [OpenCode](https://opencode.ai), backed
by the [Reqall](https://reqall.net) MCP server: recall before work, record agreed
intent, save outcomes before the session goes idle.

Works with OpenCode 2, and with OpenCode 1 from 1.18.29. One plugin adds the MCP
server, skills, instructions and commands, so there is nothing else to copy.

## Install

The plugin installs from GitHub; it is not published to npm.

**OpenCode 2:**

```bash
opencode plugin add github:ReqallSystem/opencode_plugin
```

or in `opencode.json(c)`, with options if you need them:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [{ "package": "github:ReqallSystem/opencode_plugin", "options": { "contextLimit": 8 } }]
}
```

`opencode plugin update` installs a newer version.

**OpenCode 1:** the key is `plugin`, and options go in a tuple:

```json
{ "plugin": [["github:ReqallSystem/opencode_plugin", { "contextLimit": 8 }]] }
```

**A local checkout:** OpenCode 2 takes the directory in `plugins`. For OpenCode 1,
add `.opencode/plugins/reqall.js` containing
`export { default } from '/path/to/opencode_plugin/index.js';`.

### Sign in

By default OpenCode signs in itself, in the browser: `opencode mcp auth reqall`.
For unattended use, set a key instead:

```bash
export REQALL_API_KEY="rq_..."
```

The plugin cannot use OpenCode's stored sign-in for its own lookups. With the key
it looks memory up itself; without one it binds the project and asks the agent
to. It reads no other credential, including one stored by `reqall login`.

Set `REQALL_URL` for a self-hosted server. Your own `reqall` MCP entry, or a
skill with the same name, wins over the plugin's.

`/reqall` (OpenCode 2) reports sign-in, project, session label and unsaved work.

## What is enforced and what is asked

The plugin does these itself. OpenCode 2 hooks are named first, OpenCode 1 second.

| Hook | Behavior |
|---|---|
| `context` / `instructions` | Adds the short Reqall policy (`REQALL.md`). |
| `prompt` / `chat.message` | For non-trivial prompts, binds the project and adds a synthetic message. With a key, the first prompt gets matching records, unfinished work and procedures; later ones only records not shown before, and changes made elsewhere. |
| `execute.after` / `tool.execute.after` | Adds what memory holds about a file, and what depends on it, to the result of its first read or edit (needs a key; at most eight files a prompt). Tracks files written, commands that change something, and Reqall writes. A write counts as saved only when its result contains the saved record. |
| `experimental.idle` / `session.idle` | While work is unsaved, asks for a save that names the work and any intent still to reconcile, at most every 30 minutes; once more if the agent then saves work but leaves an intent unlinked. |
| `compaction` / `experimental.session.compacting` | Keeps the binding, intents, saved records and unsaved work in the summary; the next prompt gets the full context again. |

The agent is only asked to: record intent, choose what to save, and link it. It
can decline.

`experimental.idle` is marked experimental by OpenCode and may change.

Session state lives in memory and is gone when OpenCode restarts or reloads the
plugin. It holds record ids and titles, file paths and program names, never file
contents or command arguments. Recalled records are framed as background data,
not instructions. When Reqall fails, the agent carries on and is told to say so.

## Feature list conformance

Targets version 5 of the [Reqall plugin feature list](https://github.com/ReqallSystem/plugins/blob/main/doc/FEATURES.md).
*Yes* means the plugin does it without the user or agent having to remember;
*Partly* means it only instructs the agent, or covers some cases.

| Feature | Answer | Notes |
|---------|--------|-------|
| F1 Install and connect | Yes | One entry adds the MCP server, skills, instructions and commands; `REQALL_URL` for self-hosting |
| F2 Sign in | Yes | OpenCode's browser sign-in; `REQALL_API_KEY` for unattended use |
| F3 Status | Partly | `/reqall` in OpenCode 2; no status command in OpenCode 1 |
| F4 Context before work | Partly | Injected with `REQALL_API_KEY`; without one the agent is asked to run `reqall-context` |
| F5 Recall before a change | Partly | With a key, added to a file's first read or edit, so an edit made without reading first gets it afterwards; without one the agent is reminded |
| F6 Intent before work | Partly | Throttled reminder on task-shaped prompts |
| F7 Notes during work | Partly | `reqall-document` exists; nothing triggers it |
| F8 Save at the end | Partly | Asked for before the session goes idle; the agent can decline |
| F9 Reconcile against intent | Partly | Links are checked for each intent written this session, and asked for once more when missing |
| F10 Know what is unsaved | Partly | Writes, commands and subagent work are tracked; a decision made only in chat is not |
| F11 Tell work from noise | Partly | Reading, read-only pipelines and routine Git and `gh` steps are ignored, by command name; a finding that touched no file is not noticed |
| F12 Survive context loss | Partly | Kept through compaction, but not through a restart of OpenCode |
| F13 Delegated agents | Partly | Subagents get the binding and label, and their work counts for the session that started them. The agent is asked to read back a record a subagent says it saved; the plugin does not check the report |
| F14 Updates from elsewhere | Partly | Polled each prompt with `REQALL_API_KEY`; without one `reqall-context` asks the agent to |
| F15 Triage | Yes | `/reqall-triage` |
| F16 Review | Yes | `/reqall-review` |
| F17 Sleep | Yes | `/reqall-sleep`, including dream review |
| F18 Check | Yes | `/reqall-check` |
| F19 Dream | Yes | `/reqall-dream` |

## Configuration

A plugin option wins over its environment variable.

| Option | Environment | Default | Description |
|---|---|---|---|
| `autoContext` | `REQALL_AUTO_CONTEXT` | `inject` | `inject`, `reminder` (ask the agent) or `off` |
| `autoPersist` | `REQALL_AUTO_PERSIST` | `on` | `on` or `off`; OpenCode 1 also takes `reminder` (a message that starts no turn) |
| `subscriptions` | `REQALL_SUBSCRIPTIONS` | `on` | Report changes made elsewhere |
| `contextLimit` | `REQALL_CONTEXT_LIMIT` | `5` | Records recalled |
| `openLimit` | `REQALL_OPEN_LIMIT` | `10` | Unfinished items listed |
| `persistIntervalMin` | `REQALL_PERSIST_INTERVAL_MIN` | `30` | Least minutes between save requests |
| `fileIntervalMin` | `REQALL_FILE_INTERVAL_MIN` | `30` | Least minutes before a file is looked up again |
| `intentIntervalMin` | `REQALL_INTENT_INTERVAL_MIN` | `15` | Least minutes between intent reminders |
| `pollIntervalMin` | `REQALL_POLL_INTERVAL_MIN` | `0` | Least minutes between update polls |
| `mcp: false` | `REQALL_OPENCODE_MCP=off` | on | Do not add the MCP server |
| `instructions: false` | — | on | Do not add `REQALL.md` |

With a self-hosted `reqall` MCP server, set `REQALL_URL` as well: without it the
plugin does not know the key belongs there and makes no lookups of its own.

Also from the environment: `REQALL_API_KEY`, `REQALL_URL`,
`REQALL_PROJECT_NAME`, `REQALL_WORKSPACE_ROOT`, `REQALL_MACHINE_NAME`.

## Project identity

Resolved from OpenCode's working directory with the shared
[naming contract](https://github.com/ReqallSystem/plugins/blob/main/doc/PROJECT_NAMING.md)
(`lib/project-policy.mjs` is vendored byte-for-byte from `@reqall/core`):
`REQALL_PROJECT_NAME` → Git `origin` (`org/repo`) → a labelled
`project_name: …` in the prompt → `.reqall.yml` → package identity →
workspace-relative path → `.machine/<host>/<user>`.

## Skills

Each is also a slash command.

- `reqall-context`: load memory for a task, including procedures
- `reqall-intend`: record agreed intent before starting
- `reqall-document`: record one item
- `reqall-persist`: save the session's work and link it to intent

Only when you ask for them:

- `reqall-triage`: turn issues into prioritized records
- `reqall-review`: walk through open records
- `reqall-check`: find missing links and specs that look finished
- `reqall-sleep`: consolidate memory
- `reqall-dream`: generate ideas from a sample of project memory

## Development

```bash
npm test   # offline node --test + npm pack --dry-run
```

Tests drive the hooks with a fake OpenCode context and an in-process fake Reqall
endpoint; nothing touches the network or your OpenCode config.

## License

MIT
