# DESIGN BRIEF — Several Jira accounts, one query per project (FRAN-94, epic FRAN-92)

**Goal:** connect several Jira accounts, map projects from each, give each project its own query,
and always know which account a ticket comes from and who a write is posted as. With one account,
the app stays as simple as it is today.

**Design system:** Graphite & Signal, Figma `YEY4c6AiWq1bKYuaju9qdV`, page `124:2`, section
**Jira multi-account · 75–79 (FRAN-94)** `463:55671`. Drawn on 2026-12-13 beside the existing
frames: 63, 64, 65, 66 and 70 are unchanged, and so is FRAN-103's section `449:47165` (72–74).
Behaviour is frozen in `specs/jira-multi-account.md` (FRAN-93, branch `feat/FRAN-93-spec-jira-multi-account`,
commit `66599e51`); *FR-n* below is that spec's, and where the two disagree the spec wins. An
*association* here is its *mapping*. This brief amends `specs/design/jira-tickets.md`; what it does not mention still comes from there,
**including its §Corrections** (except 11, replaced by §Accounts below). `(+)` marks a rule that is
written here but not drawn.

Read a frame at `https://www.figma.com/design/YEY4c6AiWq1bKYuaju9qdV?node-id=<id with a dash>`.

## Frames

| # | Frame | Amends | Dark | Light |
|---|---|---|---|---|
| note | Several Jira accounts — 75 → 79 | — | `468:59380` | — |
| 75 | Settings / Jira — several accounts | 66 | `465:55706` | `468:57698` |
| 75b | Settings / Jira — one account | 66 | `465:56169` | `468:57890` |
| 75c | No account | 66 | `468:57348` | `468:58940` |
| 75d | Add an account, token refused | 66 | `468:57371` | `468:58961` |
| 75e | Account menu, rename, replace token | 66 | `468:57420` | `468:58991` |
| 75f | Account row states | 66 | `468:57479` | `468:59030` |
| 75g | Query states | 66 | `468:57562` | `468:59038` |
| 75h | Remove an account | 66 | `468:57674` | `468:59072` |
| 75i | Map a project from an account | 66 | `468:61220` | `468:61345` |
| 76 | Settings / Jira — several accounts, with cohorte | 70 | `465:56517` | `468:58024` |
| 75j | Mappings that need a choice | 66 | `471:59541` | `471:59607` |
| 77 | Pick up a ticket — several accounts | 63 | `466:56237` | `468:58356` |
| 77a | List — one project in scope | 63 | `466:56870` | `468:59090` |
| 77b | List — one account, several projects | 63 | `466:56939` | `468:59100` |
| 77c | List — one section still loading | 63 | `466:57008` | `468:59117` |
| 77d | List — site unreachable, query refused | 63 | `466:57081` | `468:59141` |
| 77e | List — no account yet | 63 | `466:57162` | `468:59164` |
| 78 | Session working a ticket — several accounts | 64 | `467:56852` | `468:58496` |
| 78a | Ticket tab — token refused | 64 | `467:57319` | `468:59170` |
| 78b | Ticket tab — account removed | 64 | `467:57422` | `468:59240` |
| 78c | Roster — same key on two sites | 64 | `467:57477` | `468:59310` |
| 79 | Hand back — several accounts | 65 | `467:57478` | `468:58672` |
| 79a | Hand back — the account refused the writes | 65 | `467:57920` | `468:59330` |
| 79b | Hand back — account disconnected before the click | 65 | `471:59619` | `471:59685` |

Frames 75c–75j, 77a–77e, 78a–78c, 79a and 79b are cropped panels: only the part that changes is drawn.
75e and 75g show several states at once; in the app one form and one query editor are open at a time.
Behind the scrim of 79, the Ticket tab is the old mock. 78 is the reference for the account line and the
foot; its criteria cards are still drawn as in 64, so Correction 4 of `jira-tickets.md` (checkbox, proposal,
**Tick**) still governs them.

## The two rules everything follows

1. **An account is told apart by its name, never by a hue.** No tile, no dot, no per-account colour.
   Colour is the *connection state* only: green plug = connected, red plug and red text = refused or
   unreachable, faint plug = no token, or being checked.
2. **The account is shown only when there are two or more.** "Two or more" counts the accounts
   listed in Settings, in any state: the labels must not come and go when a token expires.

| Where | One account | Two or more |
|---|---|---|
| Settings title line | the site, in mono | `3 accounts · 1 needs a new token` |
| Settings account row | *Connected as Antoine G.*, no name | name + site |
| Associations table | no Account column, root shown beside the project | Account column, root in the hover title |
| New task, dialog head | `Jira · acme.atlassian.net` | `Jira · 3 accounts` |
| Ticket list section head | key + project | key + project + **account** |
| New task, detail | as today | account first in the meta line, and `posted as Antoine G. · Acme` |
| Ticket tab | nothing added | account line under the key |
| Hand back | `posted as you` as today | *Posted as Antoine G. · Acme* |
| Roster | nothing added | nothing added, except the same key on two sites (78c) |

## Components

New, local to the feature, in the same Figma section:

- **`Jira / Account row`** `464:55751`, variants `State=Connected` `464:55671` · `Refused`
  `464:55687` · `Unreachable` `464:55703` · `Disconnected` `464:55719` · `Checking` `464:55735`.
  Text properties: Name, Site, Detail. Plug 16 · name (`Graphite/UI Medium`) + site
  (`Graphite/Mono Small`, `text/faint`) · detail (`Graphite/Small`) · one button · `⋯`.
- **`Jira / Association row`** `464:55752`. Properties: Jira name, Account, Project, Root, Base, Query,
  *Show account*, *Show root*, *Is open* / *Is closed* (the chevron).
- **`Jira / Ticket section head`** `464:55771`. Properties: Key, Project, Account, Count,
  *Show account*.

Reused as they are: `Jira / Ticket key` `338:32107`, `Jira / Ticket row` `338:32109`, `Button`
`125:7935`, `Switch` `125:7953`, `State` `125:7904`, and the icons `plug` `125:143`, `plus` `125:9`,
`dots` `125:154`, `chevron-right` `125:15`, `chevron-down` `125:12`, `cohorte` `168:17296`.

In code: compose from `src/ui/` (`Button`, `IconButton`, `Icon`, `Switch`, `Modal`,
`SettingsField`, `SettingsSelect`, `StateIcon`). The three rows live in `src/features/jira/`; the
base branch, Francois project and unmap controls of an association keep today's behaviour, the
frame only shows them at rest.

## Tokens

Every fill and stroke is bound to `Graphite / Theme`; a light twin is the same frame in the Light mode.
The only raw paints are the Claude provider mark in 78, which is an existing brand mark.

| Use | Token |
|---|---|
| Account list, write and rule rows, table head, problem block | `bg/card` |
| Ticket section head, Ticket tab | `bg/rail` |
| Dialog, account menu, ticket list | `bg/popover` |
| Fields | `bg/input`, border `line/subtle`, focus `line/strong`, error `state/danger` |
| Selected ticket, menu item under the cursor | `bg/selected` |
| Table, separators | `line/subtle` |
| Plug: connected / refused or unreachable / no token or checking | `state/success` / `state/danger` / `text/faint` |
| Error text | `state/danger-text` |
| Account name in a row / beside other text | `text/primary` / `text/secondary`, `text/muted` in a section head |
| Site | `text/faint`, mono |
| Skeleton | `bg/raised` |

One `action/primary` button per view: *Connect* or *Replace token* in an open form, *Start work*,
*Hand back*, *Done*, *Set up Jira*. Everything else is secondary or ghost; *Remove* is `Kind=Danger`.

## Settings › Jira (75, 75b, 76)

Order: title line + **Turn off** · Accounts · Projects ↔ repositories · With cohorte (when a mapped
project has it) · Account settings · Default query · Branch and session names · What Francois may write to Jira ·
footer. Content column 680px, as today.

**Turn off** moves from the connection card to the title line: it is about the whole integration, not
one account. `(+)` Turned off, the page shows *Jira is turned off in Francois* and **Turn on**, as today.

### Accounts

| State | Plug | Detail line | Button |
|---|---|---|---|
| Connected | green | `<email> · connected as <name> · checked 2 min ago` | **Test** |
| Checking | faint | `<email> · checking…` | *Testing…*, disabled |
| Token refused | red | `<email> · Jira refused the saved token · checked 2 min ago` (red) | **Replace token** |
| Site unreachable | red | `<email> · couldn't reach Jira · checked 12 min ago` (red) | **Test** |
| Disconnected | faint | `<email> · no token saved · its 2 projects are kept` | **Reconnect** |

- The row's button is the next useful action; `⋯` holds every other one, in this order: **Test · Rename ·
  Replace token · Disconnect · Remove…**. An action that is the row's button is not repeated in the menu
  (75e draws a connected row, whose button is *Test*). *Test*, *Replace token* and *Disconnect* are absent when
  no token is saved. Menu: arrow keys, Enter, Esc; focus returns to `⋯`.
- **Rename** edits the name in place: Enter or leaving the field saves, Esc cancels. Two accounts
  cannot have the same name; the error goes under the field: *Another account is already called
  Acme.* `(+)`
- **Add a Jira account** (last line of the list) opens the form in the list: Name · Site · Email · API
  token. Name is optional: empty, it is the site without `.atlassian.net` (`acme`), or `acme · <email>` if
  that is taken (FR-4). The fields keep their values after an error, **except the token**, which is always cleared.
  Refused: *<site> refused this email and token. Nothing was saved.* under the token.
  `(+)` Unreachable: *Couldn't reach <site>.* under the site. The same site and email
  as an existing account replaces that account's token and adds no row (FR-3).
- **Replace token**, and **Reconnect** on a disconnected row, use the same form with the site and email
  as read-only text: they are the account's identity. To change them, add another account.
- **Disconnect** acts at once, without a confirmation: it forgets the token and keeps the associations,
  the queries and the account settings.
- **Remove…** always confirms, **in place**, in the account's own row (75h, FR-36): *Remove Northwind? 2 mappings
  are deleted. Sessions stay.* Then the list of those mappings, what else goes, the sessions kept, and *Disconnect*
  as the softer way. The button repeats the number: **Remove and delete 2 mappings**. `(+)` With none: *Remove
  Northwind? No mapping is deleted. Sessions stay.* and **Remove account**. With one: *1 mapping is deleted*.
  Past 6, list 6 and *and 4 more*. Focus opens on Cancel; Esc cancels.

**No account** (75c): only the form, without the Name field, and none of the sections that need an
account. Branch and session names stay `(+)`.

**One account** (75b): the row reads *Connected as Antoine G.* with *site · email · token saved · checked*
as its detail. No name is shown and *Rename* is absent from the menu `(+)`; criteria and statuses
stay where they are today, without an *Account settings* section. With cohorte, the stage map stays in
*With cohorte*, as in frame 70 `(+)`. The name appears everywhere when the second account is added.

### Projects ↔ repositories, and each project's query

- Columns: Jira project · Account (two accounts or more) · Francois project · Base · Query · `⋯`.
  Rows follow the order of the accounts, then the order in which they were added.
- The Query column reads `Default · 6 results` or `Custom · 4 results`. It can end with `counting…`
  or `not counted`.
- The whole row opens the editor (chevron, `aria-expanded`). Opening runs a count. One editor is
  open at a time.

| Query state (75g) | Field | Right figure | Line under it |
|---|---|---|---|
| Default | the default JQL, editable | `6 results` | *Uses the default query. Edit it to give ORB its own.* |
| Custom | its JQL | `4 results` | *Runs as <email>, in NW only. currentUser() is that account.* · **Use default query** |
| Counting | the draft | `counting…` | as above |
| Refused by Jira | the draft, red border | `not saved` | Jira's own message, then *The last saved query still lists tickets.* (red) · **Use default query** |
| Saved, not checked | its JQL | `not checked` | *Saved, not checked: <account> could not be reached.* (FR-37; same line when it is disconnected) |

- The query is checked and saved when the field is left, as today. Leaving it empty, or equal to the
  default, means the default. **Use default query** shows only on a custom or edited query and needs
  no confirmation.
- Francois adds the project clause itself, so nobody writes `project = NW`.
- **Default query**: the old *What "Pick up a ticket" lists* field, once on the page, in its usual place under a new
  title. It is what a project without its own query uses. Its figure is the total over those projects only.
  The limit of 50 is now per project.
- `(+)` When two accounts share a site, the Account cell is a select that offers the accounts **of that
  site** only (FR-37). Otherwise it is plain text.
- **Mappings that need a choice** (75j). *Choose an account*: a mapping from before this feature that could not
  be attached (FR-20). It shows its select, lists nothing, and says why. *Ambiguous key*: the same key on two sites
  in one cohorte root (FR-49). The same sentence goes under both rows. Neither is red: nothing failed. `(+)`
  Mapping the same key of two sites to one Francois project is refused: *<project> already has a WEB
  project, from northwind.atlassian.net.* in `state/danger-text` under the form.
- **Map a Jira project** (75i): Account · Jira project · Francois project · Map · Cancel. Choosing the
  account reloads the project list. With one account, no Account field. `(+)` An account that is not
  connected asks for the project key as text, as today. The same Jira project (site + key) mapped
  twice: *ORB on acme.atlassian.net is already mapped, through Acme.*

### Account settings (two accounts or more)

One foldable block per account, in the order of the list. Each holds the criteria source, the start
status, the hand-back status and, when a project mapped from it has cohorte, the stage map: status and *Also posts*.
Folded, the line shows `In Progress → In Review`; a missing status reads *pick a status*, and an
account without a working token adds *saved names, token refused*. Blocks open by default for
accounts that still need a status, and for the first account. Names come from each site's own
workflows and are never copied from one account to another.

The four write switches stay global and lose their inline status picker. The line under a transition says
where the name comes from, and names the accounts that have none: *To its account's status — off for
Northwind until one is picked*.

### With cohorte (76)

*With cohorte* keeps what is global: the bridge switch and the three rules (*To Do counts as validated*, *Offer
Through cohorte first*, the CP4 proposal). The stage table moves to *Account settings*, one per account (FR-52,
FR-53), with its *Also posts* column and its switches. *Post the CP1 plan* is therefore a switch on the row
*framing · building · checkpoint*, no longer a global line. `(+)` A table never saved keeps today's **Save stage
map** line, per account.

## New task › From a ticket (77)

- The list has one section per Jira project in scope, in the order of Settings. The head sticks to the
  top while its tickets scroll. It is a heading for screen readers (`Orbit, Acme, 2 tickets`) and is not
  a stop for the arrow keys.
- **One project in scope: no section head** (77a), as today. The project switcher still decides the scope.
- The modal asks once per account, in parallel (FR-41), so the sections of one account arrive together. A slow or failing one never hides, blocks or reorders the others.

| Section state | Count | Line | Action |
|---|---|---|---|
| Tickets | `2` | the rows | — |
| Loading | `…` | skeleton row after 300ms | — |
| Empty | `0` | *No tickets match this query.* | **Edit in Settings** |
| Token refused | `—` | *Jira refused the token saved for Acme support.* (red) | **Reconnect** |
| Site unreachable | `—` | *Couldn't reach northwind.atlassian.net.* (red) | **Retry** |
| Query refused | `—` | *Jira refused this query: <message>* (red) | **Edit in Settings** |
| Disconnected `(+)` | `—` | *Acme support is disconnected.* | **Reconnect** |
| More than 50 `(+)` | `50+` | after the rows: *Showing the first 50 — narrow the query in Settings* | **Edit in Settings** |

- **Retry** reloads that section only (FR-42). **Reconnect** opens Settings › Jira with that account's form open;
  **Edit in Settings** opens it with that project's editor open. Blank task works in every state.
- With one account, errors do not name it: *Jira refused the saved token.* `(+)`
- With one project in scope, the same lines show without a head `(+)`.
- The filter hides sections with no matching ticket but keeps the ones in error. No match anywhere: *No
  ticket matches this filter.*
- The foot shows the query of the selected ticket's project, prefixed by its key when there are several.
- The detail pane starts its meta line with the account, names it in the mapping line (*ORB (Acme) is
  mapped to orbit…*), and says who the start write is posted as.
- No account (77e): *No Jira account yet* + **Set up Jira**, and an empty detail pane.

## Ticket tab, Hand back, roster (78, 79)

- **Ticket tab**: the account line (`Acme` + site) sits right under the key, and the line under **Hand
  back** ends with *Posts to Jira as Antoine G. · Acme.*
- **Token refused** (78a), **site unreachable** or **disconnected** `(+)`: *FROM JIRA* shows the error, names
  the account and offers **Reconnect Acme** (or **Retry**). Criteria, checks and links are local and stay
  usable. Hand back stays available for the pull request.
- **Account removed** (78b): the line reads *No account* + the site; the block is neutral, not red, since the
  user did it: *No Jira account covers ORB on acme.atlassian.net.* + **Open Settings › Jira**. The project has to
  be mapped again, through the same account added back or another account of that site. An account of the site
  that is still there does **not** take over by itself.
- **Hand back** (79): *Posted as Antoine G. · Acme* under the summary, once for all Jira lines, and again on
  the comment, which is public.
- **Known before the click** (79b): when the account is disconnected, refused or removed, the Jira lines are off and
  disabled with the reason, the line under the summary names the account, and **Reconnect Acme** sits beside it.
  The pull request line works (FR-48).
- **After a failure** (79a): each failed line starts with the account and says what did not change: *Acme: Jira
  refused the saved token. ORB-412 is still In Progress.* Each keeps its own **Retry**; one **Reconnect
  Acme** covers them all. A comment is never lost. **Another account on the same site is never used
  instead.** A start write that fails gives the same sentence in its toast `(+)`.
- **Roster**: the key chip and the rows do not change. When two sessions in the roster have the same key on two
  sites, their second line starts with the account name (78c). The chip's hover title always gives the
  site when there are several accounts `(+)`.

## Choices made here, not in the spec

To keep or to overrule in MJ-6, MJ-7 and MJ-8, whose frames these are:

1. *Turn off* moves to the title line.
2. Options per account are one section, *Account settings*, with a foldable block per account.
3. The account line in the roster appears only when the same key comes from two sites (78c).
4. The actions of an account are one button + `⋯`, rather than five buttons in the row.
5. *Rename* is hidden with one account, since the name shows nowhere.

## Constraints

English copy, weight ≤ 600, every control reachable with the keyboard. Minimum window 720px: under
it the Account column drops its width first, then names are cut with an ellipsis and a hover title;
the query column and the chevron always stay. Errors are text, never colour alone.
