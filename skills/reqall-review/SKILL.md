---
name: reqall-review
description: Walk through the project's open Reqall records with the user and apply what they decide. Use when the user asks to review, update, resolve or archive open memory.
disable-model-invocation: true
---

# Review Open Records

Walk through open records for the current project and triage them
interactively with the user.

Use the Reqall MCP tools from the connected `reqall` server. The host may prefix
their names (`reqall_search`). "When the server offers" a tool or a field means it
is in the tool list or schema you can see; use the fallback otherwise.

## Steps

1. **Identify the project** — Use the project policy below, preserving
   an explicit operation argument or binding supplied by the host. Call
   `upsert_project` with that exact name to get the `project_id`.

2. **Fetch open records** — Call `list_records` with `project_id`
   and `status: "open"`. If the user specified a kind filter (e.g.
   "review my issues"), add `kind` accordingly. Otherwise fetch all kinds.
   Follow pagination before claiming every record was reviewed.

   When the server offers `unfinished`, call it with the `project_id`
   first and take the records in its order: what blocks other work, what is
   blocked, open issues, todos and specs, then work in progress and open
   tests. It shows the most recently changed records of each section with a
   `total`, so `list_records` is still what completes the list. It also
   reports link gaps on specs; mention the counts and leave them to
   `reqall-check`.

3. **Present each record** — For each open record, show its kind, title,
   and status. Call `get_record` for the full body if needed.
   Ask the user:
   - Is this still relevant?
   - Should the status change? (resolve, archive)
   - Does it need more detail or updates?
   - Are there related records to link?

   Before the user changes or closes a record that others may depend on, call
   `implications` with its id (when offered) and say what it affects.

4. **Apply updates** — Based on user responses:
   - `remember` (or `upsert_record` on an older server) with
     the record's `id` and only the changed fields; pass new relationships
     inline via `links` on that same call
   - `reconcile` for status changes alone and for new relationships
     between records that are otherwise unchanged: collect them and send one
     call with `status_updates` and `links` (at most 20 of each). On an older
     server use `upsert_record` and `upsert_link`
   - `delete_record` only if explicitly requested
   - a status change is not implementation evidence: do not resolve a spec
     or arch record because the user says the work is done — that belongs
     to an outcome record that `implements` it

5. **Verify and summarize** — Check each record, link and status result
   (`created` / `existing` and `updated` / `unchanged` succeed; `error` is a
   partial failure to repair with `reconcile` or `upsert_link`,
   never by recreating the record). Report what
   changed: records updated, resolved, archived, and links created,
   separately from anything that failed.

## When Reqall is unavailable

If the tools are missing or calls fail, do not retry in a loop. Carry on with
the user's task and say that memory was not read or written.

## Write attribution

The OpenCode plugin supplies this session's label (`opencode:…`) in the Reqall
context it injects. Pass it as `session_id` on every Reqall write whose tool
schema lists that argument (`remember`, `reconcile`, `upsert_project`,
`upsert_record`, `upsert_link`, `delete_record`, `delete_link`, `sleep_apply`,
`merge_projects`, …), and omit it when the schema does not. If no label reached
you, make up `opencode:<short random string>` once and reuse it for the whole
session. The label only shows where a write came from: it is not a credential.

## Project identity contract

Reuse the exact host-provided project identity throughout recall, work, persistence, and verification. Without a host binding, resolve: trimmed `REQALL_PROJECT_NAME` → network Git `origin` (final two path segments, trailing slash/`.git` removed) → explicitly labelled `project_name`/`project` prompt selection or retained session selection → nearest valid ancestor `.reqall.yml`/`.reqall.yaml` → nearest package identity (`package.json`, `go.mod`, `Cargo.toml` at each directory) → exact cwd-relative path within a known workspace → `.machine/<short-lower-hostname>/<os-user>`. Never infer identity from arbitrary slash tokens or an unconstrained directory basename. Labels accept `:`/`=` and plain, single/double-quoted, or backtick values; first labelled match wins, not synthetic report examples. Environment and network Git override retained selections at the next turn; mid-turn hooks reuse the bound identity. `REQALL_MACHINE_NAME` overrides the whole sanitized lowercase host segment (including deliberate dots); use the OS account, not USER/USERNAME.

Read regular UTF-8 metadata files ≤64 KiB. Reqall YAML supports simple top-level string `project` (preferred) or `name`, matching quotes and trailing comments; reject duplicate keys, malformed quotes, nested/complex values, booleans/null/numbers. Package identity is string `package.json.name` (valid `@scope/name` becomes `scope/name`), complete Go `module`, or simple quoted Cargo `[package] name`. Skip invalid/unreadable values. Automatic identities allow ASCII letters/digits/`_-.` in nonempty slash segments; reject absolute/drive/UNC/backslash/tilde and `.`/`..` segments. Search ancestors through the containing workspace root inclusive, otherwise filesystem root. `REQALL_WORKSPACE_ROOT` (cwd-relative or `~/` supported), else nearest regular `.reqall-workspace`, sets the boundary; resolve symlinks before containment, do not replace an invalid explicit root with a marker, and do not use an empty root-relative identity. Preserve all relative segments. Deliberate manual SLEEP targets override automatic discovery; account preferences may deliberately target `.user`.
