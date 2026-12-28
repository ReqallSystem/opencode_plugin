---
name: reqall-dream
description: Sample a diverse cross-section of project memory and save practical improvements, counterfactuals and speculative leaps as dream records. Use when the user asks to dream on a project.
disable-model-invocation: true
---

# Dream — Generative Memory Review

Review a diverse cross-section of this project's memory and generate 3–6
proposals spanning practical improvements, counterfactual end-states, and wild,
almost-hallucinatory leaps. Dreams are saved as `dream` records (excluded from
normal search, recall, and listing by default) and later reviewed in SLEEP.

Use the Reqall MCP tools from the connected `reqall` server. The host may prefix
their names (`reqall_search`). "When the server offers" a tool or a field means it
is in the tool list or schema you can see; use the fallback otherwise.

## Automatic redaction

The server replaces values that look like secrets or personal data (API keys,
tokens, private keys, connection strings, card and government id numbers,
email addresses, phone numbers, IP addresses) with a placeholder such as
`[redacted:github_token]` before it saves a record. Any other long
random-looking string (a base64 blob, a generated id or token) becomes
`[redacted:high_entropy]`; file paths are left alone. A placeholder in a saved
record is expected: do not resend or reword the record to get the value stored.

## Steps

1. **Sample the project** — Resolve the exact `project_name` using the Project
   identity policy above. Call `dream_sample` with `project_name`, plus
   `prompt` if the user supplied a seed topic or question, and
   `include_other_projects: true` **only** if the user explicitly asked for
   cross-project wildcards (default is `false`, and the server skips it on
   shared or public targets). Do **not** call `upsert_project` first —
   `dream_sample` resolves without creating a project. If `dream_sample`
   is not offered, the server is older: say so and stop. Do not rebuild a
   sample from `list_records`.

2. **Check minimum memory** — If `stats.project_record_count < 3`, say there
   isn't enough project memory to dream on yet and stop.

3. **Inspect the sample and verify truncated sources** — Read every sampled
   record, its `sample_reason`, its 1-hop `links`, and `existing_dreams`. Avoid
   repeating anything already in `existing_dreams` or tracked as a linked
   `todo` or `issue`. **Before claiming a contradiction, proposing an edit, or
   citing details from a shortened excerpt on any record with
   `body_truncated: true`, call `get_record` on it first.**

4. **Generate 3–6 dreams across two tiers**:
   - **Practical (`DREAM:` prefix, 2–4 records):**
     - Stale or contradicting memory: a live `arch` or `spec` conflicting with
       an open `issue` or newer `proc`, with a concrete proposed update.
     - Counterfactual end-state: simulate *"what does the system look or behave
       like once this `todo` or `issue` is resolved?"* and name the follow-on
       simplification or capability.
     - Missing synthesis: an `orphan` + `hub`, or `proc` + `spec`, that imply a
       cleaner abstraction or missing invariant.
   - **Speculative / liminal (`WILD:` prefix, 1–2 records):**
     - Assumption inversion: invert a core assumption in a sampled `arch`/`spec`.
     - Unexpected collision: fuse two unrelated sampled records (or a
       `cross_project` wildcard) into a novel feature or architecture jump.
     - Constraint removal: imagine the biggest recurring bottleneck in the
       sample vanished — what would you build instead?
     - Even wild dreams must cite the exact sampled record IDs that sparked
       them and state *what would have to be true* for the idea to work.

5. **Save or display** — Check `project.can_write`:
   - If `project.can_write` is `true`: auto-save each dream via
     `remember` (or `upsert_record` on an older server) with `project_id: project.id` (when the tool schema
     lists `project_name`, pass the exact project name with it; on updates
     `project_name` only checks the record's current project), `kind: "dream"`,
     `status: "open"`, `title` (`DREAM: ...` or `WILD: ...`), a concise
     structured `body` (`Sparked by`, `Proposal`, `Why it matters`, and for
     `WILD:` `What would have to be true`), inline `links` using
     `relationship: "related"` to each inspiring record with `linkable: true`
     (cite any non-linkable inspirations in the body text instead), and
     `session_id` when the schema lists it.
   - **Duplicate handling for dreams:** if the save returns
     `action: "deduplicated"`, treat it as already saved. If it fails with code
     `duplicate_candidate`, **skip saving that dream** (do **not** pass
     `allow_duplicate: true` and do not overwrite the existing dream) and note
     which existing record it matched.
   - **Check inline link results:** every inline link reports `created`,
     `existing`, or `error`. Repair an `error` with `upsert_link` (never
     by creating the record again) and report any unresolved error.
   - If `project.can_write` is `false`: present the dreams directly in your
     reply without saving them and note that the project is
     read-only (or writes are disabled).

6. **Report** — Summarize sampled counts (by `sample_reason`, seed prompt if
   used, and whether cross-project wildcards were skipped), list every saved
   (or displayed) dream with its ID, tier, title, and inspiring source IDs, and
   note any skipped duplicates or link errors.

## Guardrails

- **Never mutate non-`dream` records during `dream`.** Propose updates as
  `dream` records linked `related` to the target.
- **Only use `related` links** from a `dream` (the server rejects `implements`,
  `tests`, `blocks`, and `parent` on dreams).
- **Never pull private material into a shared or public project.** Cross-project
  wildcards are off by default and never used on shared/public targets.
- **No fabricated record IDs.** Cite only IDs returned by `dream_sample` or
  verified via `get_record`.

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
