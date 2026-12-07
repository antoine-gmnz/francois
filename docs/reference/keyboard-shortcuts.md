# Keyboard shortcuts

Francois is keyboard-first throughout, with full mouse support alongside every binding below.

::: info When single-key shortcuts are suspended
All single-key shortcuts (`1`–`6`, `d`, `t`, `o`, `w`, `n`, `a`, `x`, `s`, `c`, `/`, `⏎`, `[`) are
suspended while you're typing in any text input, while the SHELL terminal has focus, or while a
modal is open — so typing "not" into the composer never opens tabs. `⌘K`/`Ctrl+K` always works,
everywhere.
:::

::: tip Two bindings that no longer exist
`]` and `c`-to-collapse belonged to the right column, which design turn 7a dissolved into the
roster. The four panels are main-pane tabs now — `3`–`6` open them. In DIFF, `c` still commits.
:::

## Global

| Key | Action |
| --- | --- |
| `1` / `2` | Focus the roster / the main pane |
| `3`–`6` | Open the agents / MCP servers / skills / workflows tab (press again to return to SESSION) |
| `d` | Toggle the DIFF tab (press again to return to SESSION) |
| `t` | Toggle the SHELL tab (press again to return to SESSION) |
| `o` | Toggle the OVERVIEW tab (press again to return to SESSION) |
| `w` | Close the active agent tab (no-op on the built-in tabs) |
| `n` | New session |
| `a` | New agent (when a session is active) |
| `[` | Fold the roster to its 46px rail, or unfold it |
| `⌘K` / `Ctrl+K` | Toggle the command palette |
| `⌘⇧C` / `Ctrl+Shift+C` | Open the [Cohorte](/guide/cohorte) actions menu (not from SHELL or an input field) |
| `esc` | Dismiss the command palette or an open modal |

## In the roster (pane `[1]` focused)

| Key | Action |
| --- | --- |
| `/` | Open the session filter |
| `↑` `↓` | Move the keyboard cursor through the list |
| `⏎` | Select the session under the cursor |
| `esc` | Clear / close the filter |

## Inside the SESSION composer

| Key | Action |
| --- | --- |
| `⏎` | Send |
| `⇧⏎` | Newline without sending |
| `↑` | Recall the previous sent message (only with no selection and the caret on the first line) |
| `↓` | Move back toward the newest message; past it, restore the draft you were typing |
| `⌘V` / `⌃V` | Paste — an image on the clipboard is attached to the turn instead of pasted as text |
| `⌃C` | Interrupt the running turn (only when nothing in the composer is selected — `⌃C` with a selection still copies it; macOS `⌘C` is untouched either way) |
| `/` | Open the slash-command menu (at the start of the input) |
| `↑` `↓` (menu open) | Move the slash-menu selection |
| `⏎` (menu open) | Run the highlighted command |
| `⇥` (menu open) | Complete the highlighted command's name |
| `esc` (menu open) | Dismiss the menu |

## Inside the command palette

| Key | Action |
| --- | --- |
| Type | Fuzzy-filters the command list live |
| `↑` `↓` | Move the highlighted command (wraps at both ends) |
| `⏎` | Run the highlighted command |
| `esc` | From a secondary step (e.g. Switch model), go back to the top level; from the top level, dismiss — clicking the backdrop also dismisses |

## In the AGENTS tab

| Key | Action |
| --- | --- |
| `↑` `↓` | Move between agent cards |
| `⏎` | Expand / collapse the selected card's activity trail |
| `x` | Kill the selected running agent |

## In the SKILLS tab

| Key | Action |
| --- | --- |
| `/` | Filter the skills list |

## In the WORKFLOWS tab

| Key | Action |
| --- | --- |
| `↑` `↓` | Move between workflow-run cards |
| `⏎` | Expand / collapse the selected run's declared phases |

## Inside SHELL

| Key | Action |
| --- | --- |
| `⌃C` | Interrupt the running foreground process |
| `⌃L` | Clear the screen |

Everything else you type is forwarded to the underlying PTY exactly as a normal terminal would
receive it — including `esc`, which the terminal swallows.

## Inside DIFF

| Key | Action |
| --- | --- |
| `/` | Focus the file filter (`esc` clears it and returns to the tree) |
| `↑` `↓` | Move the cursor one visible row in the folder tree |
| `→` | Expand a collapsed folder, or step into an expanded one |
| `←` | Collapse an expanded folder, or jump to the parent folder |
| `⏎` | Select the file under the cursor, or fold/unfold the folder under it |
| `s` | Stage all |
| `c` | Commit |

See [Diff & shell](/guide/diff-and-shell) for what each of these panes actually does, and
[Command palette](/guide/command-palette) for the full command registry `⌘K` searches.
