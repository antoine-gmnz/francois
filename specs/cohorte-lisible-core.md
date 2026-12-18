---
id: cohorte-lisible-core
feature_id: cohorte-lisible-core
title: Cohorte lisible — contract + core for stages/decisions (CL-7) and Open log / Open the spec (CL-8)
status: in-review
branch: feat/fran-75-contract-core
created: 2026-12-11
depends_on: [cohorte-native-v4, cohorte-drive-control, wsl-filesystem, ctrl-click-links]
reviewed_base:
reviewed_digest:
design_files: ["figma:YEY4c6AiWq1bKYuaju9qdV?node-id=421-45062 (C2 stage rows)", "figma:YEY4c6AiWq1bKYuaju9qdV?node-id=427-45526 (C4 What the lead decided, Open the spec, Open log)"]
---

# Cohorte lisible — contract + core (FRAN-82 · FRAN-83)

> **Amended 2026-12-14 by [`cohorte-1x`](cohorte-1x.md)**: Francois follows `@plica/cohorte` 1.x. Where this
> spec names cohorte 4.x, CP4, `accept`, the `acceptance` stage or a `/cohorte-*` command that was renamed,
> `cohorte-1x` wins.

## 1. Summary

Epic FRAN-75 « Cohorte lisible ». This spec covers only the **contract and Rust core** half of
CL-7 (FRAN-82) and CL-8 (FRAN-83); the rendering in `src/features/cohorte` lands later, once the
front branches of the epic are merged. CL-7 completes the feature's history the core already
exposes (`stages[]`, `decisions[]`) with what the "What the lead decided" block needs — the
options offered and the decision's source — and bounds it. CL-8 gives the feature an openable
spec path and a way to open both the spec and the drive's full log.

## 2. Goals & non-goals

- **Goals**: decisions carry `options` and `source {kind, ref, quote}`; the history is bounded;
  `feature.spec` is set only for an existing file inside the project root or its linked
  worktree; one command opens the spec or the drive log, WSL projects included.
- **Non-goals**: any component, store or CSS change (front stories of CL-7/CL-8); a read-only
  CODE-tab viewer for files outside an `EditorRoot` (would need an `EditorRoot` kind of its own).

## 3. Flows

- C2 stage rows read `feature.stages` (state icon · name · model · `endedAt − startedAt`); without
  it they fall back to the drive tail (CL-3).
- C4 "What the lead decided · N" lists `feature.decisions`: question → `chosen`, the source as a tag
  (`spec §5` from `source.kind` + `source.ref`, `you, 17:05` from `by` + `at`).
- "Open the spec" shows iff `feature.spec` is present; click → `cohorte_open({root, ticket, target:'spec'})`.
- "Open log" shows iff `drive` is present; click → `cohorte_open({root, ticket, target:'log'})`.

## 4. Functional requirements

- **FR-1** `stages[]` / `decisions[]` keep their existing shape and gain, on decisions only,
  `options?: string[]` (absent when empty; ≤ 12, string or `{label}` entries) and
  `source?: {kind, ref, quote}` (absent when not an object).
- **FR-2** Bounds: newest 20 decisions, newest 60 stages, oldest first; question, `chosen`, options,
  quote and note ≤ 600 chars (one limit, so a picked option still equals `chosen`), rationale ≤ 4000
  (the person's own words, which `jira::mirror::abandon_reason` posts), short fields ≤ 160; cut at a
  char boundary with `…`.
- **FR-2b** A list poll resolves its specs in `fetch_list`, before the state lock (each one stats the disk).
- **FR-3** Cohorte 4.2.0 documents (no `options`/`source` beyond what they carry) parse unchanged.
- **FR-4** `feature.spec`: the document's `feature.spec` / `feature.specPath` if present (absolute,
  or relative to the worktree), else `specs/<ticketId>.md` in the worktree (the root when the
  feature has none). Kept only when it canonicalises to an existing **file** inside the canonical
  project root, or inside the worktree **when that worktree is the root or a linked worktree of the
  same repository** (its `.git` file's `gitdir` under the root's common dir `worktrees/`). Never a
  `.git` internal; a ticket id that is not a plain file name deduces nothing. Otherwise absent.
- **FR-5** WSL: a Linux path Cohorte writes under a `\\wsl$`/`\\wsl.localhost` root is mapped through
  that root's own UNC prefix (pure — `wsl::wsl_unc_to_linux`, no `wsl.exe` spawn).
- **FR-6** `spec` is resolved wherever a state for a root is produced — status poll, list poll,
  action document — so a poorer list state never drops it.
- **FR-7** `cohorte_open` opens, in the first detected IDE (the `editor_open_target` launcher), the
  kept `feature.spec`, or the kept `drive.log` mapped onto this host when it is an existing `*.log`
  under a `cohorte-ui/drives/` directory. The webview never supplies the path.

## 5. API contract

Amends `contract/cohorte-native-v4.ts`:

```ts
export interface CohorteDecision { /* … */ options?: string[]; source?: CohorteDecisionSource; }
export interface CohorteDecisionSource { kind: string; ref: string | null; quote: string | null }
export interface CohorteFeature { /* … */ spec?: string | null }   // absent = unknown/refused
export type CohorteOpenTarget = 'log' | 'spec';
export interface CohorteOpenPayload { root: string; ticket: string; target: CohorteOpenTarget }
// invoke('cohorte_open', p): Promise<Result<null>>
// errors: COHORTE_NOT_DETECTED, INVALID_INPUT, EDITOR_NOT_FOUND, EDITOR_LAUNCH_FAILED
```

`stages`/`decisions` were already on `CohorteFeature` (cohorte-native-v4, ticket-screen rework) —
not duplicated onto `CohorteFeatureState` as the ticket's wording suggested.

## 6. Why not the existing editor commands (CL-8 check)

- `editor_open` / `editor_open_external` take an `EditorRoot` (`project` | `session`) and refuse any
  path outside it. The drive log is in the account config dir (`<cfg>/cohorte-ui/drives/<h>/<t>.log`)
  and Cohorte's worktrees are siblings of the root (`/repo` → `/repo-<ticket>`): neither reachable.
- `editor_open_target({ req: { sessionId, target } })` opens any existing absolute file, but needs a
  session (its cwd) and maps a Linux path only when that session runs in WSL; the Cohorte view is
  per-project. It remains a fallback for `spec` (already a host path) when a session is at hand.

## 7. Acceptance criteria

- [x] serde round trip on `v4.3.0/status-cp2-answer-at-terminal.json` and `status-no-control.json`.
- [x] every `v4.2.0/status-*.json` fixture still parses.
- [x] a spec path outside the root and its worktree is refused; traversal and `.git` refused.
- [x] no known spec → `spec` absent.
- [x] WSL path mapping through the root's UNC prefix (pure test; not run against a real distro — none on the dev box).
- [x] front: rendering without `stages`/`decisions` identical to CL-3/CL-1 (`cohorte-lisible-front`).
