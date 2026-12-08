# DESIGN BRIEF — Orchestrator session (`orchestrator-session`)

**Goal:** create an orchestrator from a goal, approve the plan of sessions it proposes, then watch and unblock the fleet from one view.

**Design system:** Figma *Redesign · Graphite & Signal* (`YEY4c6AiWq1bKYuaju9qdV`, page `124:2`). Frames: `60 · Orchestrator / Conducting` `330:30603`, `61 · Spawn plan — approval` `334:30777`, `62 · New orchestrator` `335:30944`, light twins `L60` `335:31569`, `L61` `335:31928`, `L62` `335:32207`, rationale note `335:32369`. Reuse the existing kit: `State`, `Button` (Attention / Secondary / Ghost), `Switch`, `Composer`, `Tag`, lucide icons (`Workflow` for the orchestrator glyph). Tokens: `src/styles.css`. Desktop app, no mobile.

## Screens / views

- **60 · Conducting.** This is the main pane of an orchestrator session; the session panel is closed by default.
  - **Header:**
    - name, an `Orchestrator` tag (`bg-selected`, glyph + 11px Medium `text-secondary`) and a state chip `Conducting · N sessions · mm:ss` (`tint-running`);
    - right side: `Pause fleet` (becomes `Resume fleet`), then `Stop all` (stop glyph), then the panel toggle.
  - **Conductor column**, 452px, `bg-canvas`, with a 1px `line-subtle` rule on its right:
    - a label row with `CONDUCTOR` (11px Medium `text-muted`) and the model on the right (mono 11);
    - the transcript: the user message card, assistant text, then a **spawn group** card with one row per step (`Spawn`/`Queue` label, mono name, mono `project · branch` muted, state glyph, time);
    - a mono `text-faint` CLI hint line;
    - a **routed-to-you** notice (`tint-attention` + `tint-attention-line`): `<child> needs you` · Open, with the sentence "Approvals never go to the orchestrator";
    - the composer, placeholder `Steer the orchestrator…`.
  - **Fleet column**, `bg-rail`:
    - **Header row** (1px rule below): counts with state glyphs (`N running` cyan, `N needs you` violet, `N done` green, `N queued` muted), a spacer, then the `Parallel` and `Tokens` meters (label, 36px bar, mono value). The Tokens meter is clickable and opens a small popover to edit the limits.
    - **Step list**: a mono `text-faint` index column 20px wide, then one card per step (`bg-card`, `line-subtle`, radius 6, padding 12/14). A card holds:
      - a head: state glyph, name (SemiBold 13), mono `project · branch`, and a time on the right in the state colour;
      - the brief (12px `text-secondary`);
      - an activity box (`bg-input`, mono 12) showing the current tool or last line;
      - a foot: `+a −d`, `N files`, a 26px context bar plus tokens, and an action (`Open` / `Review`).
    - Card variants:
      - **Needs you:** tinted violet, with inline `Allow` (violet fill, `state-attention-on` text) and `Deny`.
      - **Queued:** dashed `line-default` outline, no fill, `after i · j`, a clock line "Starts when … finish", and `Start now`.
      - **Blocked:** dashed outline with a danger line "Dependency failed".
      - **Failed:** danger text with the error.
      - **Removed:** a muted "removed" label.
- **61 · Plan approval**, the same layout:
  - The header chip turns violet: `Waiting on you · plan of N`. Only `Stop` remains.
  - Conductor: the transcript ends with the **approval card** (`tint-attention`), which holds:
    - a title `Spawn N sessions?` (SemiBold 14) and its age;
    - a summary sentence;
    - wrap chips `Model · Permissions · Parallel · Budget · Git`;
    - a mono argv preview box, 2 lines, ellipsized;
    - actions: `Approve & spawn ⌘⏎` (Attention), `Edit plan` (Secondary), a spacer, `Deny` (Ghost).
  - Fleet header: `PROPOSED PLAN · N sessions · K projects · draft`, with the hint `Drag to reorder · ⌫ drops a step`.
  - **Draft cards**: dashed outline, `Pending` glyph, ✎ and ✕ in the head, the brief, and chips `Project`, worktree (branch glyph + mono), `Model`. Clicking ✎ turns the card into inline inputs for name, brief, project select, branch, model and depends-on (multi-select of earlier steps). The list ends with `+ Add a session to the plan`.
  - The plan after a decision:
    - **Denied:** the cards are greyed (opacity .5) under a `Denied` header.
    - **Withdrawn:** the cards disappear and the note "Withdrawn" shows.
- **62 · New orchestrator**: the New task dialog with a `Session | Orchestrator` segment in its head. Orchestrator mode shows:
  - `What is the goal?` (textarea), `Name`;
  - `Scope — projects it may spawn into`: chips with ×, then `+ add`, which opens the project picker;
  - `Orchestrator model`;
  - `Sessions it spawns`: three stepper boxes (Max in parallel 1–16, Max sessions 1–64, Token budget with steps of 500K, `—` = none), then default chips `Model · Permissions · Where (own worktree each) · Git · Base`, then the line "Each spawned session shows up in your roster under <name>.";
  - **Guardrails**: a bordered list of three rows (title Medium 13 + 12px description + Switch): `Ask before spawning` (on), `Approvals come to you` (on, **locked**: it shows the switch but cannot be turned off, with the tooltip "Always on"), `Let sessions spawn sessions` (off);
  - footer: `Every spawn goes through the francois CLI`, `Cancel`, then `Start orchestrator ⌘⏎`.

## Roster

- **Orchestrator row:**
  - glyph `Workflow` in cyan when it is running and violet when it needs you;
  - the meta line reads `Conducting N sessions · K needs you`, or `Wants to spawn N sessions`, or `Budget reached`;
  - the row sits in WAITING ON YOU while it has a proposed plan or its budget is reached.
- **Children** (nesting itself comes from cli-companion): indented, with a 1px `line-default` left rail. A queued step is not a session and does not appear in the roster.
- **A child's approval card** shows `via <orchestrator> · step N` (mono 11, `text-muted`) under its head.

## Flows

1. New task, switch to Orchestrator, fill the form, Start: the session opens on the Conductor/Fleet view (empty Fleet: "No plan yet — the orchestrator will propose one").
2. The plan arrives: notification, the roster moves the row to WAITING ON YOU, and the Fleet shows draft cards. The user edits, then clicks Approve: the cards turn into live cards.
3. A child needs approval: Allow/Deny on its Fleet card or in the roster; Open jumps to the child's session.
4. Budget reached: the Tokens meter turns violet and a banner appears at the top of the Fleet ("Budget reached — no new sessions. Raise budget").

## Data shown

Everything comes from `OrchestratorState` (`plan.steps[*]` with `state`, `argvPreview`, `dependsOn`; `paused`, `tokensUsed`, `budgetReached`, `liveChildren`, `spawnedTotal`), the `SessionMeta.orchestrator` config, and each child's live `SessionMeta` (status, branch, context, diff stats). A `tokensPartial` budget shows `≈` before its value.

## Notes / constraints

- Colour is for state only. There is no new hue: cyan means running, violet means blocked on you, green means done, red means failed, and dashed means queued or draft.
- Font weights cap at 600. There are no inline styles except runtime widths for the bars.
- Window ≥ 1080px: the Fleet column is fluid and the Conductor stays at 452px. Below 1080px the Conductor shrinks to 360px.
- Keyboard:
  - **Approval card:** ⌘⏎ approves.
  - **Focused draft card:** ⌫ drops the card; Enter edits it.
  - **Fleet:** ↑/↓ moves the card focus; Enter opens the focused child.
- Copy is in English, like the rest of the app.
