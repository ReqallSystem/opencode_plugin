---
name: reqall-check
description: Check whether the project's specs, work and tests are linked in Reqall, and fix what the evidence supports. Use when the user asks for a project check or about missing links.
disable-model-invocation: true
---

# Check Links

Are this project's specs, work and tests connected? `reconcile` (or
`check_project` on a server without it) reports the gaps. This skill decides
what each one means and, with the user's agreement, fixes what the evidence
supports.

`review` walks through open records. `check` looks at links.

A gap is a missing link: nothing is stored, and the gap disappears when the
link is added. **A pass means someone linked the records.** It does not mean
the implementation is correct or complete, or that a test was run and passed.

Use the Reqall MCP tools from the connected `reqall` server. The host may prefix
their names (`reqall_search`). "When the server offers" a tool or a field means it
is in the tool list or schema you can see; use the fallback otherwise.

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

## What counts as evidence

The check counts an `implements` or `tests` link into a spec only when
the record it comes from is evidence:

| Kind | Counts when |
|------|-------------|
| `todo`, `issue` | `resolved` (anything else is planned or abandoned) |
| `arch` | `resolved` or `active` |
| `work` | any status |
| `info`, `proc`, `test` | any status except `inactive` |
| `spec` | never: specs use `implements` among themselves as a hierarchy |

A test counts when it `tests` the spec, or `tests` a record that `implements`
the spec. One step only.

Specs that are `resolved` or `active` are checked. A cancelled spec is
`inactive` and a superseded one is `archived`; neither is checked.

## Steps

1. **Identify the project** — Use the project policy below, preserving
   an explicit operation argument or binding supplied by the host. Call
   `upsert_project` with that exact name to get the `project_id`. If
   neither `reconcile` nor `check_project` is offered, the server
   is older: say so and stop.
   Do not rebuild the check from `list_records` and `list_links`.

2. **Run the check** — Call `reconcile` with the `project_id` and
   **without** `links` or `status_updates`: that is a read-only audit. When it is
   not offered, call `check_project`, which returns the same rules. Pass
   the exact project name as `project_name` when the tool schema lists it. If the
   user named a rule (`spec_implemented`, `spec_tested`, `spec_unblocked`,
   `work_implements`, `spec_open_implemented`), pass it as `rule`. Show the
   counts per rule. Results cover only records you can read, so another reader
   of a shared project may see different gaps. If you know the user cannot
   write to the project (it is shared as view-only, it is someone else's public
   project, or there is no active plan), report the findings and stop here. If
   a write is refused for that reason later, stop and report; do not retry.

3. **Group the findings by record** — One spec can appear under several rules.
   Take up to 10 records, `should` rules before `info` rules, and say how many
   are left for another run. Compare each finding with the spec's `blocked_by`:
   call `get_record` on each blocker, and when `blocked_by_total` is
   larger than the list, page through `list_links` (`direction:
   "incoming"`, `relationship: "blocks"`). Skip a finding that an open blocker
   already names and say it is tracked, but keep the spec's other findings: a
   tracked missing implementation does not cover a missing test.

4. **Investigate each one** — Read the record (`get_record`) and its
   links (`list_links`), search the project (`search`), and look
   at the repository: commits, pull requests, test files. When the search
   schema lists them (older servers do not), pass `include_body: true` with a
   `max_body_chars` budget, and read a search result with `get_record`
   only when it has `body_truncated: true` or no `body`.

5. **Choose an action for each finding** — One record may need more than one.

   | What you find | What to do |
   |---------------|------------|
   | A record already describes the work or the test | Add the link from that record. Link a test to the spec or to a lasting record, not to a `work` log: Sleep removes logs |
   | There is proof but no record (a commit, a pull request, a test file) | Create a `todo` (`resolved`) or a `test` that names the proof, with the link |
   | The kind or status is wrong | Correct the record |
   | A blocker is only a follow-up | Add a `related` link, then delete the `blocks` link |
   | The spec was cancelled or superseded | Set it to `inactive`, or to `archived` with a `related` link to its replacement |
   | An open spec is finished (`spec_open_implemented`) | Set it to `resolved`, if the user treats specs that way |
   | The work or the test does not exist | Create an `open` todo that `blocks` the spec and names the gap |
   | Nothing is wrong, or it is unclear | Leave it and say why |

6. **Show the proposed changes and ask once before writing** — For each: the
   evidence, the project it will be written to, and who can read that project.
   Apply only what the user agrees to. A declined proposal is left alone and
   reported as declined.

7. **Write, then check every result** — In this order, so that the last call
   sees every change:
   1. New records, and changes to a title, body or kind: `remember` (or
      `upsert_record`) with inline `links`. A create can come back as a
      duplicate candidate (see Duplicate check).
   2. A `blocks` link the user agreed to replace: put its `related` replacement
      in place first, then `delete_link`. Nothing else is deleted.
   3. Links between existing records and status changes: one
      `reconcile` with the approved `links` and `status_updates` (at most
      20 of each; send more in a further call). It applies them and runs the
      check again. On an older server use `upsert_link` and
      `upsert_record`.

   Every link reports `created`, `existing` or `error`, and every status update
   `updated`, `unchanged` or `error`. A saved record, or a batch that returned
   normally, can still hold a failed one. Repair a failed link with
   `reconcile` (or `upsert_link`), never by creating the record
   again. Fix or report each one; never assume.

8. **Compare before and after** — Take the "after" counts from the last
   `reconcile` call. If anything was written after it, or it was not
   offered, run the check from step 2 again, with the same `rule` if one was
   named. Report per rule, naming every link added, every record created or
   changed, and everything that was declined, skipped as tracked, or failed.

## Guardrails

- **Do not add a link to make the check pass.** Every new link must name what
  supports it: a commit, a pull request, a test file or a recorded run. "The
  tests pass" is not evidence that this spec is tested. A list that never
  reaches zero is expected.
- **Do not move private evidence into a wider audience.** If the proof is in a
  private project or repository and the spec is shared or public, do not
  describe it in a record there unless the user approves that disclosure. A
  link alone reveals nothing: it is shown only to someone who can read both
  ends.
- **A status change is not evidence.** Do not resolve a spec because the user
  says the work is done; link the record that shows it.
- **A real gap stays visible.** An open todo that `blocks` the spec keeps the
  spec flagged as blocked. That is intended: it is not finished. Resolving the
  todo clears it.
- **Never delete a record here.** The only deletion is a `blocks` link the user
  agreed to replace with `related`.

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
