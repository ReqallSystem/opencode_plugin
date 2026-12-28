---
name: reqall-document
description: Record one meaningful work item in Reqall while the session is still going. Use after a substantive edit, decision or finding — lighter than a full session persist.
---

# Document Work Item

Record work as it happens, without interrupting the user. This is lighter
than the full `reqall-persist` skill: it saves one work item rather than an
entire session.

Use the Reqall MCP tools from the connected `reqall` server. The host may prefix
their names (`reqall_search`). "When the server offers" a tool or a field means it
is in the tool list or schema you can see; use the fallback otherwise.

## When to Skip

Do **not** create a record if the tool use was:
- A read-only operation (reading files, searching, listing)
- A trivial or failed command (e.g. `ls`, `pwd`, a no-op edit) — a failed
  command is not completed work, though a useful diagnosis of the failure
  may still merit an `issue` or `info` record
- A test run that produced no new findings
- Successful Git bookkeeping — `git add`/`commit`/`push`/`fetch`/`pull` or
  `gh pr create`/`merge` — for work that is already documented
- A formatting-only change with no semantic impact

Only document **meaningful** work: file creation, substantive edits,
build/deploy commands, database migrations, configuration changes, etc.

## Classification Table

| Work type                          | kind    | status   |
|------------------------------------|---------|----------|
| Bug fix                            | issue   | resolved |
| New bug discovered (not yet fixed) | issue   | open     |
| Completed task                     | todo    | resolved |
| New task identified (not yet done) | todo    | open     |
| Architectural change or decision   | arch    | resolved |
| New or updated specification       | spec    | open     |
| Test scenario added                | test    | open     |
| Progress on a larger task (a step, not a standalone deliverable) | work | active |
| Procedure: the steps for a recurring action (how to release, migrate, add a dependency) | proc | active |
| Durable reference note: fact or convention that fits no other kind | info | active |
| Trivial / no-op                    | --      | skip     |
| Git bookkeeping only (commit, push, PR create/merge) | -- | skip |

Most incremental tool activity is **progress**, not a finished deliverable.
Record it as `work` — and prefer updating the session's existing `work`
record (found via search in step 3) over creating one per tool use. Work
records are ephemeral: SLEEP promotes their durable content and deletes the
log. Use `todo/resolved` only for a discrete task that is genuinely complete.

Write a `proc` record as numbered steps or pseudocode, one action per
record. Search for an existing procedure first and update it instead of
writing a second one; when the work showed a step of an existing procedure
is wrong, correct that record; set one `inactive` when it no longer
applies. When the `kind` enum in the tool schema does not list `proc`
(older server), save the note as `info` instead.

## Title Conventions

Prefix titles to aid scanning:
- Issues: `BUG:`, `TASK:`, `BLOCKER:`
- Specs and decisions: `SPEC:`, `ARCH:`, `API:`, `AUTH:`, `DATA:`, `UI:`
- Features: `FEAT:`, `REFACTOR:`
- Tests: `TEST:`
- Procedures: `PROC:`
- Work logs: `WORK:`

## Automatic redaction

The server replaces values that look like secrets or personal data (API keys,
tokens, private keys, connection strings, card and government id numbers,
email addresses, phone numbers, IP addresses) with a placeholder such as
`[redacted:github_token]` before it saves a record. Any other long
random-looking string (a base64 blob, a generated id or token) becomes
`[redacted:high_entropy]`; file paths are left alone. Nothing is reported when
this happens, and the record is saved and searchable as usual. A placeholder
in a saved record is expected: do not resend or reword the record to get the
value stored. Write records so they make sense without such values.

## Duplicate check

Creating a record (`remember` or `upsert_record` without `id`) never overwrites
another one.
The server compares the new record with those of the same project and kind:

- **Same title and body as an existing record**: that record is returned with
  `action: "deduplicated"`. Its text was not touched, but a `status` you sent
  replaces the one it had, and each of your `links` is tried and reports its own
  result. Treat the record as saved, check the links, and do not send a repeat
  with a status you do not mean.
- **A look-alike exists** (same title, or similar content): the call fails
  with code `duplicate_candidate`. **Nothing was saved and no links were
  applied.** The error lists the candidates (`id`, `title`, `status`,
  `similarity`, `written_by_this_session`, `excerpt`). Decide, then resend:
  - It is the same item (for example a record this session's earlier save just
    wrote): resend with that `id` to update it. Write the body so it keeps
    what the existing record says and adds what is new; call `get_record`
    first when the excerpt is not enough.
  - It is a different item that only shares the topic: resend the same call
    with `allow_duplicate: true`.
  Never stop at the error, and never use `allow_duplicate` just to get past it.

Omit `allow_duplicate` when the tool schema does not list it (older server).

## Steps

1. **Identify the project** — Route by content: account-wide
   preferences/conventions go to `.user`; machine-specific config/fixes go to
   the `.machine/<hostname>/<os-user>` project named in the project policy below; all
   repo-anchored work uses the session's bound `project_name`. Call `upsert_project` with that name to get
   the `project_id`.

2. **Evaluate the work** — Look at what was changed, decided or found.
   Decide whether this is worth documenting. If trivial, output
   "Nothing to document." and stop.

3. **Look for existing records** — When the server offers `recall`,
   call it with a short description of the work and the `project_name` to
   find records that may already track this item. It ranks work logs below
   decisions, so to find this session's `work` record pass `kind: "work"`
   and `project_only: true`. Without `project_only` it also returns other
   projects' records.

   When `recall` is not offered (older server), call `search`
   instead. When the tool schema lists them (older servers do not), pass
   `include_body: true` with a `max_body_chars` budget so the bodies come
   back with the results. Either way, call `get_record` only for a
   result with `body_truncated: true` or no `body`.

   If an existing record of this project covers this work, update it in step 4 by passing its
   `id` rather than creating a duplicate.

4. **Save the record** — Call `remember` (or `upsert_record` on
   an older server) with:
   - On a create, `project_id` from step 1. When the tool schema lists
     `project_name`, pass the exact project name with it.
   - On an update, `id` and **no** `project_id`: a `project_id` moves the
     record into that project. `project_name` alone is safe, as it only checks
     the record's current project; if it is refused, the record belongs to
     another project, so leave it there and link to it instead.
   - `kind` and `status` from the classification table
   - A short, descriptive `title` with the appropriate prefix
   - A `body` summarizing what was done and why. Include file paths,
     command output, or other details useful for future semantic search.
   - `links` (when the tool schema offers it): the relationships from
     step 5, inline on this same call, so the record and its edges land
     together.

5. **Link** — If step 3 found related records, connect them inline via
   `links` above. Between two records that already exist, or when `links` is
   unavailable, use `reconcile` with `links` (or `upsert_link`
   on an older server):
   - A bug fix `implements` a spec
   - A test `tests` an architecture decision
   - A new task is `related` to or `blocks` an existing record
   - A spec is `parent` of sub-specifications
   - A `work` record `implements` the spec/arch it is progressing toward
     (intent recorded by `reqall-intend`), when one exists. Keep it `active`
     while anything is left to do, and say what is left in the body: an
     `active` record does not settle the intent, `reqall-persist` does

6. **Check results** — the record result must be `created`, `updated` or
   `deduplicated`, and every inline link result `created` or `existing`. An `error` link means partial
   persistence: repair with `reconcile` (or `upsert_link` on
   an older server) between the existing records; never recreate the record. Confirm with `list_links`
   when a result was ambiguous.

7. **Summarize** — Output a one-line summary of what was documented,
   naming any link that could not be repaired (or "Nothing to document."
   if skipped). Documenting one item does not reconcile the session:
   `reqall-persist` still runs at the end.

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
