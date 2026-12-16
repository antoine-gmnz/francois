# Adding a provider

Francois runs a session on one of two kinds of provider. Pick the family
first: it decides everything else.

| Family | Who runs the agent loop | Credential | What you write |
|---|---|---|---|
| **API key** | Francois' own loop over `POST /chat/completions` (`AgentRuntime` `francois`) | an API key + base URL | one catalog row |
| **CLI agent** | the vendor's own CLI, driven over the Agent Client Protocol (ACP) | the CLI's own login, in a per-account home | a descriptor: two core files, three contract/front rows, one capability row |

Nothing in `src/features/` other than the catalog (`src/features/accounts/providers.ts`)
should change for either family. `npm run quality` fails if a vendor's name is spelled
anywhere else in `src/` (rule `provider-literal`).

## Family 1 — an API key (OpenAI-compatible endpoint)

The provider must serve an OpenAI-compatible `/chat/completions` (with SSE
streaming and tool calls). Francois' loop does the rest; no core change.

1. `src/features/accounts/providers.ts` — add (or fill in) the provider's row in
   `PROVIDERS`: `id` (also add it to `ProviderId`), `name`, a two-letter
   `monogram`, a neutral `hue` token, `apiBaseUrl` (prefilled in the endpoint
   form) and `hosts` (the exact, lowercased hostnames whose endpoint accounts
   belong to it). Leave `cliLogin`, `cliTool` and `cliAccount` at `null`.
2. Optional — a session mark: if the transcript should show the vendor's own
   mark rather than the generic one, add its host to `ENDPOINT_HOSTS` (and a
   label and monogram, if the mark is new) in `src/ui/provider-mark.ts`.

Check: add an account with a real key in the Accounts modal, *Test* it, and run
a turn. The account kind is `openai-compatible`; nothing new is persisted.

## Family 2 — a CLI agent over ACP

The vendor CLI keeps its own loop, its own tools and its own login; Francois
spawns it once per session (`<cli> … stdio`, JSON-RPC over NDJSON) and renders
what it streams. Read `src-tauri/src/session/adapter/acp/mod.rs` for what the
generic client does and does not do (it advertises no `fs` and no `terminal`:
the agent does its own I/O).

### Establish these facts first

Write each one down with its evidence (help text, the CLI's source, a capture).
The descriptor is only as right as these answers.

| Fact | Where it goes | Example (Grok) |
|---|---|---|
| The ACP entry: the argv that starts an ACP agent on stdio | the profile's `args` function | `grok … agent --no-leader -m <model> stdio` |
| The variable that relocates the CLI's config/credential home | `VendorCli.home_env` | `GROK_HOME` |
| The file that exists, relative to that home, once the account is signed in | `VendorCli.signed_in_marker` | `auth.json` |
| How the CLI signs in **without a terminal** | `VendorCli.login_argv` (+ `login_input`) | `["login"]` — opens a browser, writes the marker, exits. Gemini has no `login` subcommand: its login is `["--acp"]` with `initialize` + `authenticate` written to stdin (`login_input`); such a login is over when the CLI answers the last line, and is then stopped. A re-login waits for the marker to be *new* |
| The ACP `authenticate` method a turn sends before `session/new`, if any | `AcpProfile.auth_method` | `grok.com` |
| How Francois' permission modes map onto the CLI's own approval/sandbox flags | the `args` function | `--sandbox workspace` … |
| The ACP `session/set_mode` id for plan mode, if the agent has one — or a flag in the `args` function when only the CLI's own flag is known | `AcpProfile.plan_mode` | `plan` (Gemini: `None`, `--approval-mode plan`) |
| The models, the first being the default | `AcpProfile.models` | `grok-4.6`, `grok-4.5` |
| Variables every spawn needs | `VendorCli.env` | — |
| The npm package, docs URL and display name | `VendorCli` | `@xai-official/grok` |
| Non-standard ACP traffic (questions, usage, hidden tools) | an `Extensions` table | `acp/xai.rs` |
| Which wire dialect the vendor's API speaks | `ProviderProtocol` | `openai` |

Two of these are **one-way doors**. The runtime id, the account kind
(`<id>-cli`) and the protocol are persisted on every session and account; once
shipped they can never change. The runtime id **must** be the CLI's binary
name: the contract derives the CLI tool id and the account kind from it, the
install catalog keys on the binary, and `vendor_cli.rs`'s tests check that the
kind serializes as `<binary>-cli`. Only add a `ProviderProtocol` value when
the vendor's wire is genuinely neither of the existing ones (Gemini added
`google`).

### The edits

1. **`contract/common.ts`** — add the id to `VendorCliRuntime`. That alone adds
   the account kind `'<id>-cli'` and the `CliToolId` (both derived in
   `contract/multi-account.ts`), and teaches the `provider-literal` rule the
   new names. A new `ProviderProtocol` value, if any, goes in the same file.
   The file sits just under the 1000-line cap — keep the additions to the
   union members themselves.
2. **`src-tauri/src/vendor_cli.rs`** — the account side, all in this file:
   - an `AccountKind` variant with `#[serde(rename = "<id>-cli")]`;
   - its arm in `AccountKind::vendor_cli()`;
   - a `VendorCli` const row (every field of the table above that names it);
   - the row in `ALL` (its place there is its place in the install catalog);
   - the kind in the test's `KINDS`.

   The install card, *Add account*, *Sign in* and the row's `signedIn` all read
   this row: there is no command to write.
3. **`src-tauri/src/session/adapter/descriptor.rs`** — the session side, all in
   this file:
   - an `AgentRuntime` variant with `#[serde(rename = "<id>")]` (and the
     `ProviderProtocol` variant, its `serialize` and `deserialize` arms and
     its name in the `unknown_variant` list, if you added one);
   - the profile's `args` function and the `AcpProfile` static
     (`super::acp::{AcpProfile, AcpModel, LaunchSettings}`; `extensions:
     &super::acp::Extensions::NONE` for an agent that speaks plain ACP);
   - `static <ID>_ADAPTER: super::acp_session::AcpAdapter =
     super::acp_session::AcpAdapter(&<ID>_ACP);`
   - the `ProviderDescriptor` row: `transport: Transport::Acp(&<ID>_ACP)`,
     `adapter: &<ID>_ADAPTER`, `account_kind`, `protocol`, `home_env:
     Some(vendor_cli::<ID>.home_env)`, `signed_in: |home|
     vendor_cli::<ID>.signed_in(home)`, the capability baseline and live-only
     keys (see step 4), `native_continuity: false`, `cancel_via_permission:
     false`, `retired: false`;
   - its arms in `descriptor()` and `descriptor_for_kind()` (the compiler
     points at both);
   - the runtime in `ALL_RUNTIMES` (a test-only constant at the bottom of
     the file, which the ACP suite and the capability tests also walk), and in
     the tests' `index_of` and `ALL_KINDS`.
4. **`src-tauri/src/session/adapter/capability-matrix.json`** — the runtime's
   row. `none` and `stale-all` list the baseline, `live-all` the baseline plus
   the live-only keys, `live-none` and `invalid` are empty. Start from Grok's
   row: `modelSwitching`, `images`, and `permissions` live-only (approvals
   arrive as ACP `session/request_permission`, answerable only while the
   connection is up).
5. **`contract/multi-provider-seam.ts`** — the runtime's row in `CAPABILITIES`
   (one entry per capability, a reason on every unavailable one, agreeing with
   the matrix) and in `DESCRIPTORS` (`accountKind`, `liveOnlyKeys` equal to
   the core row's, the runtime's `name`).
6. **`src/features/accounts/providers.ts`** — the provider's catalog row:
   `cliLogin: '<id>'`, `cliName: '<id>'`, `cliTool: '<id>'` and
   `cliAccount: cliRoute('<id>-cli', '<placeholder label>')`. If the vendor's
   provider row already exists (an API-key provider), fill those four fields
   in rather than adding a second row.

The session mark is the runtime's own name when `src/ui/provider-mark.ts`
already has a mark of that name; if it does not, add one there (label and
monogram) — `provider-mark.test.ts` fails until you do.

### When the plain adapter is not enough

`AcpAdapter` (`src-tauri/src/session/adapter/acp_session.rs`) refuses a turn
when the account has no home of its own or the home lacks the sign-in marker
(so `authenticate` never runs against the user's own CLI home, nor starts a
login mid-turn), lists the profile's models, and runs the generic ACP runtime. A provider that needs more — a model catalog read
from the CLI's own config, a notice on the first turn — gets its own adapter
module beside `grok/`, registered in `scripts/quality/native-boundary.mjs`'s
list of files allowed to implement `SessionAdapter`. An agent that speaks
non-standard requests (a question extension, usage in `_meta`) gets an
`Extensions` table beside `acp/xai.rs`. Both are beyond "a descriptor alone":
say so in the PR.

### Capturing a fixture

Every ACP provider commits at least its handshake, so the suite can run it with
no network: `specs/research/fixtures/acp/<binary>-handshake.ndjson`, the agent's
stdout, one JSON-RPC message per line, for

```
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false},"clientInfo":{"name":"probe","version":"0"}}}
{"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"<an empty dir>","mcpServers":[]}}
```

sent to the ACP entry with the home variable pointing at a **fresh, empty
directory** — never your real home, and never a home you then commit. Without
a login, `session/new` answers an auth error: that is the expected capture. A
few lines of Node writing those two requests to the child's stdin and copying
its stdout is enough (`specs/research/acp-transport.md` §1 has the commands the
spike used). Before committing, scrub anything personal: e-mail addresses,
account and team ids, host names, absolute paths under your user directory.

An authenticated turn is captured the same way with a signed-in home, in the
`{"run","dir","ms","msg"}` format described in `acp-transport.md` §4 (both
directions, one run per scenario). It costs real requests on a real account,
so it is optional — list the provider's live turn as **not verified** when you
have none.

### How the suite covers a new provider

- `descriptor.rs`'s tests hold every runtime to its matrix row, every account
  kind to exactly one runtime, and every ACP profile to the home its descriptor
  names; `capabilities.rs`'s hold the core's capability guard to the same
  matrix. `vendor_cli.rs`'s hold every kind to its row and its persisted name.
- `acp/fake_agent_tests.rs` runs **every** ACP profile, through the production
  spawn path, against `fake-acp.cjs` (`acp/fixtures/`), a scripted ACP agent
  that replays the profile's committed handshake: it checks the argv and env
  the profile builds, the `authenticate` it sends, and that the captured auth
  error ends the turn cleanly. A provider with a handshake fixture is covered
  with no test of its own.
- `contract/multi-provider-seam.test.ts` reads the Rust enums and holds the
  contract tables to them; `src/lib/runtimeCapability.matrix.test.ts` holds the
  front's capability reading to the shared matrix.

### Where this guide was wrong (FRAN-8)

Gemini was added by following this page as first written. What it got wrong,
now corrected above:

- Three tests still pinned the provider set — a count of matrix rows in
  `capabilities.rs`, and lists in `providers.test.ts` / `cliTools.test.ts` that
  used Google as *the* provider without a CLI. They were made generic in a
  `refactor:` commit before Gemini; nothing on this page needs them any more.
- The descriptor row has a `signed_in` field the first version did not name.
- `ALL_RUNTIMES` is a module-level test constant, not a list inside the tests.
- A new `ProviderProtocol` value touches three places, not two.
- "Pick the runtime id as the binary name" was a suggestion; it is a rule.
- A CLI with no `login` subcommand (Gemini) signs in over ACP on stdin, and a
  plan mode can be a CLI flag rather than an ACP mode id.
- The checklist missed the feature-map row and the stale `dead_code` allow;
  both were done outside the steps and are now listed.

### Checklist

- [ ] Family chosen; for a CLI agent, every fact in the table above written
      down with its evidence.
- [ ] The six edits above (seven with a new mark); nothing else in `src/features/`.
- [ ] `specs/research/fixtures/acp/<binary>-handshake.ndjson` captured and scrubbed.
- [ ] `npm run quality`, `npm test` and `cd src-tauri && cargo test` green.
- [ ] A row for the provider in the CONVENTIONS.md feature map.
- [ ] Any `#[allow(dead_code)]` the provider makes stale removed (Gemini made
      `Extensions::NONE`'s go).
- [ ] Measured: `git diff --stat <base>` for the provider's commit, quoted in the PR.
- [ ] In the PR, what was verified live and what was not (login, an
      authenticated turn, approvals, stop, resume).
