---
name: reqall-sleep
description: Compress Reqall project memory — consolidate, split, compact, skip, crosslink, and review work logs and dreams. Use when the user asks to sleep, compress or tidy project memory.
disable-model-invocation: true
---

# SLEEP — compress project memory

**Goal:** Preserve **knowledge** in a **minimal number of short, non-redundant records**.
User invoked sleep → rewrite and delete are expected. Compression is the point.
Knowledge = decisions, outcomes, constraints, IDs, contracts — not session prose.

Ops (fixed names): `consolidate` · `split` · `compact` · `skip` · `crosslink` · `promote` · `discard` · `keep_dream`

Rate-limited ~once per 24h per project. **Modest progress is success** — do not boil the ocean.

Use the Reqall MCP tools from the connected `reqall` server. The host may prefix
their names (`reqall_search`). "When the server offers" a tool or a field means it
is in the tool list or schema you can see; use the fallback otherwise.

## Decision table

| Signal | Action |
|--------|--------|
| Server cluster of highly similar resolved/archived | **consolidate** → one terse record; **sources deleted** |
| Isolated resolved/archived; durable but verbose/redundant | **compact** |
| Isolated resolved/archived; pure noise (ack, empty, no durable fact) | **skip** |
| Active/open; 2+ clearly separable topics | **split** (original deleted by apply) |
| Active/open; single topic, already clear | leave (no op) |
| Cross-project pair; same concept, discovery-useful | **crosslink** |
| Cross-project pair; superficial token overlap | omit |
| `work_review`: unique durable information after comparison | **promote** → supported durable kind(s); the work log is deleted |
| `work_review`: no unique durable information after comparison | **discard** only after preserving useful relationships |
| `dream_review`: actionable idea worth tracking | **promote** → lasting kind (strip `DREAM:`/`WILD:`; confirm before `spec`/`arch`); dream is deleted |
| `dream_review`: promising idea not ready for action yet | **keep_dream** → sets `status: active` in place (leaves review queue) |
| `dream_review`: stale, moot, or already covered | **discard** → deletes the dream |
| Candidate unclear / not obvious | **omit this pass** (not a full-run refuse) |

`promote` / `discard` apply to `kind: work` and `kind: dream`. `keep_dream`
applies only to `kind: dream`. Never emit `work` or `dream` from consolidate,
split, or promote.

Prefer clear, concise records and useful links over perfect coverage. A long but appropriate record can wait for a later sleep.

## WORK review policy

Use host equivalents of the tool names below, and only advertised operations/kinds.
If the required reads or operations are unavailable, omit the candidate this pass.

1. Read each WORK log with `get_record`, paginate incoming/outgoing `list_links`,
   and read linked ARCH/SPEC and other durable records. Use project-scoped `search`
   to find existing intent and knowledge, especially when links are missing.
2. **Alignment is not redundancy.** Preserve unique implementation constraints,
   regression fixes, test evidence, outcomes, and remaining limitations even when
   the work followed its spec. Use `promote` into appropriate durable kinds.
3. **Discard only after comparison shows no unique durable information.** Identify
   the surviving records that cover useful content; a knowledge-free log needs none.
   Preserve useful relationships on durable records before discarding: `discard`
   deletes the log's links too. If coverage or relationship meaning is unclear, omit.
4. Preserve an evidence-backed unresolved deviation as a linked `issue`, separating
   expected behavior, observed behavior, and uncertainty about the cause. The
   implementation or the spec may be wrong. Do not automatically rewrite ARCH/SPEC.
5. **Missing links do not prove new requirements.** Reuse intent found by search.
   Promote a novel fact to `info` (or another fitting durable kind); use `spec` only
   for confirmed requirements, never to turn an unapproved proposal into a decision.
6. **Leave ambiguous cases unchanged.** Preserve historical qualifications: dated
   test results and past PR state are not current deployment/runtime guarantees.
7. Before apply, snapshot source records/links and re-read touched records for drift.
   After apply, inspect every result, read back outputs and surviving links, and
   verify deleted sources return structured not-found. Link a new issue to its
   relevant intent with `upsert_link` if needed, then verify. Repair only confirmed
   missing edges. Never replay a destructive batch after an ambiguous response.

## DREAM review policy

If `dream_review` is absent from `sleep_candidates` or `keep_dream` is not
offered by `sleep_apply`, the server predates dream review: skip this section
and continue with the rest of SLEEP.

1. Read each dream with `get_record`, inspect its `related` links with
   `list_links`, and read the linked records before deciding.
2. **Promote actionable ideas** into lasting kinds (`todo`, `issue`, `info`,
   `proc`, `test`, or — only with explicit user confirmation — `spec`/`arch`).
   Strip `DREAM:` / `WILD:` prefixes, use the target kind's standard prefix and
   not-yet-done status (`open`, or `active` for `info`/`proc`), and drop
   speculative scaffolding. **Never promote a dream to `spec`
   or `arch` without explicit user confirmation** — a dream is not an
   approved requirement or decision.
3. **Keep promising dreams** with `keep_dream` when an idea is worth revisiting
   but not ready for action; it marks the dream `active` in place so it leaves
   the `dream_review` queue.
4. **Discard stale, moot, or duplicate dreams** with `discard` when already
   covered or invalidated by current records.
5. Leave unclear dreams unchanged (omit this pass).

## Steps

1. **Identify the project** — Use the project policy below, preserving
   an explicit operation argument or binding supplied by the host. Call
   `upsert_project` with that exact name to get the `project_id`.
2. **Candidates** — `sleep_candidates` with `project_id`. If rate-limited, report next eligible time and stop.
3. **Summary** — counts: consolidate clusters, compact/skip pool, split, crosslink, work_review, dream_review (when present). Empty → "No eligible candidates this pass."
4. **Select ops** — decision table, WORK review policy, and DREAM review policy above. Prefer obvious wins; small batch is fine. Bodies: terse, non-redundant.
   - **consolidate** — `kind: "arch"`, `status: "resolved"`; best title; keep knowledge from all members; wording is disposable.
   - **compact** — same id; leaner form.
   - **split** — focused sub-records; kind/status fit each topic (usually match original).
   - **crosslink** — only when useful for discovery.
   - **promote** — preserve unique durable knowledge and evidence (or an actionable dream idea, stripping `DREAM:`/`WILD:`); drop the narrative. Confirm before promoting a dream to `spec` or `arch`.
   - **keep_dream** — mark a promising dream `active` in place so it leaves future `dream_review` passes.
   - **discard** — for `work`, only after the comparison and relationship checks above; for `dream`, when stale, moot, or already covered.
5. **Apply** — one `sleep_apply` with the batch. No per-op confirmation, except before promoting a dream to `spec` or `arch`.
6. **Verify** — inspect every apply result for partial failures; do not retry the whole destructive batch after an ambiguous response.
7. **Report** — consolidated / compacted / split / crosslinked / skipped / promoted / kept_dreams / discarded / errors. If candidates were capped: note to run again later.

## Rules

- Knowledge ≠ wording. Prose is disposable; durable facts are not; dreams are not yet knowledge.
- **consolidate always deletes sources** (server). **promote** and **discard** delete the source work log or dream. **keep_dream** keeps the dream as `active`. Do not keep originals on consolidate/promote/discard.
- Do not ask whether rewrite/delete is OK — user ran sleep — except before promoting a dream to `spec` or `arch`, which requires confirmation.
- Unclear candidate → omit; do not invent merges or splits.
- Server authorization does not replace client judgment or record/link readback.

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
