# MP-0 · Spike ACP — quels CLIs le parlent vraiment (FRAN-2) · + FRAN-16

> Statut : **spike terminé — décision FINALE (§5)**. Poignée de main sur 5 CLIs (§2) + **tour authentifié Grok capturé en direct** (§4, `fixtures/acp/grok-authenticated-turn.ndjson`) ; les 4 autres CLIs restent vérifiés seulement jusqu’au handshake. Alimente FRAN-7 (MP-5).
> Date : 2026-12-09 · Hôte : Windows 11, Node 24.21.0, npm 11.19.0.

## 1. Méthode

- Chaque CLI installé dans un préfixe **isolé** : `npm i --prefix D:/francois-spike/cli/<nom> <paquet>` (rien de global, rien dans le repo).
- Sonde : `D:/francois-spike/scripts/acp-probe.mjs` (hors repo). Elle lance le mode ACP avec `cwd` = dossier temporaire, `USERPROFILE`/`HOME` = dossier vide jetable, la variable de home relocalisée vers `D:/francois-spike/homes/<nom>`, et sans `CLAUDECODE`/`ANTHROPIC_API_KEY`. Elle envoie sur stdin :
  1. `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":true,"writeTextFile":true}},"clientInfo":{"name":"francois-spike","version":"0.0.0"}}}`
  2. `{"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"<tmp>","mcpServers":[]}}`
  puis capture stdout ligne à ligne, tue l'arbre de processus (`taskkill /T /F`).
- Aucun login, aucun identifiant existant (`~/.claude`, `~/.codex`, `~/.grok`…) : le `HOME` de chaque sonde est vide.
- Les fixtures sont nettoyées (chemins temporaires et home → `<TMP_CWD>`/`<HOME>`, hostname, UUID d'agent, e-mails ; la liste des slash-commands projet de l'utilisateur dans la fixture Claude est remplacée par un compteur).
- Preuve de relocalisation du home : **comportement** (la sonde crée bien ses fichiers dans le home relocalisé) + source/aide quand disponible.

## 2. Tableau par CLI

| CLI | Version | Flag / sous-commande ACP | Home relocalisable | Verdict |
|---|---|---|---|---|
| **grok** (`@xai-official/grok`) | 1.0.106 | `grok agent stdio` | `GROK_HOME` — prouvé | **supporté** (handshake complet ; tour non vérifié) |
| **gemini** (`@google/gemini-cli`) | 0.73.0 | `gemini --acp` (`--experimental-acp` déprécié) | `GEMINI_CLI_HOME` (remplace le *home* ; données dans `<dir>/.gemini`) — prouvé | **supporté** (handshake ; tour non vérifié) |
| **qwen** (`@qwen-code/qwen-code`) | 0.29.7 | `qwen --acp` | `QWEN_HOME` — prouvé | **supporté** (handshake ; tour non vérifié) |
| **codex-acp** (`@zed-industries/codex-acp`, déprécié → `@agentclientprotocol/codex-acp`) | 0.16.0 | binaire dédié `codex-acp` (aucun flag) ; le `codex` 0.155.1 installé n'a **pas** de mode ACP natif | `CODEX_HOME` — prouvé | **supporté via adaptateur** (handshake ; tour non vérifié) |
| **claude-code-acp** (`@zed-industries/claude-code-acp`, renommé → `@agentclientprotocol/claude-agent-acp`) | 0.16.2 | binaire dédié `claude-code-acp` (aucun flag) | `CLAUDE_CONFIG_DIR` — prouvé | **supporté via adaptateur** (handshake + `session/new` réussi sans auth ; tour non vérifié) |

Tous parlent JSON-RPC 2.0 en NDJSON sur stdio, `protocolVersion: 1` accepté, `loadSession: true` annoncé partout. **Aucun tour authentifié n'a été exécuté : « supporté » ne veut dire ici que « parle ACP et répond correctement à `initialize` »**. Les comportements de tour (streaming, outils, permissions, annulation, reprise réelle, usage) restent **non vérifiés** pour les 5 (voir §4).

### 2.1 Preuves brutes

**grok 1.0.106** — `grok agent --help` : `stdio  Run the agent over stdio`.
Commande : `GROK_HOME=D:/francois-spike/homes/grok grok agent stdio`.
`initialize` → `{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"promptCapabilities":{"image":true,"audio":false,"embeddedContext":true},"mcpCapabilities":{"http":true,"sse":true},"sessionCapabilities":{"list":{},"resume":{},"close":{}},...},"authMethods":[{"id":"grok.com","name":"Grok","description":"Sign in with Grok"}],"_meta":{"agentVersion":"1.0.106","modelState":{"currentModelId":"grok-4.6","availableModels":[...]},"availableCommands":[...]}}`
`session/new` → d'abord 6 notifications propriétaires `{"method":"_x.ai/session/setup","params":{"phase":"auth"|"resolve_workspace"|"folder_trust"|"plugin_registry"|"mcp_merge"|"persistence_init"}}`, puis `{"id":2,"error":{"code":-32000,"message":"Authentication required","data":"no auth method id provided"}}`.
Home : `GROK_HOME` est lu par le bootstrap npm (`grok-bootstrap.js` : `const GROK_HOME = process.env.GROK_HOME ?? defaultGrokHome()`), par `grok --help` (`grok du` : « Disk usage for $GROK_HOME ») et vérifié par comportement (`README.md`, `config.toml`, `sessions/`, `bin/` créés dans le home relocalisé).
Particularités : extensions `_x.ai/*` (hooks bloquants `pre_tool_use`/`stop`/`subagent_stop`, `fs_notify`), `sessionCapabilities` `list/resume/close`, modèles + efforts de raisonnement dans `_meta.modelState` (utile à FR-25 de la spec grok). **Un leader partagé** existe (`--leader`, `~/.grok/leader.sock`, `--leader-socket`) : à neutraliser (`--no-leader`) pour un spawn isolé par compte.

**gemini 0.73.0** — `gemini --help` : `--acp  Starts the agent in ACP mode`, `--experimental-acp  ... (deprecated, use --acp instead)`.
Commande : `GEMINI_CLI_HOME=D:/francois-spike/homes/gemini GEMINI_CLI_NO_RELAUNCH=true gemini --acp`.
`initialize` → `{"protocolVersion":1,"authMethods":[oauth-personal, gemini-api-key, vertex-ai, gateway],"agentInfo":{"name":"gemini-cli","version":"0.73.0"},"agentCapabilities":{"loadSession":true,"sessionCapabilities":{"close":{}},"promptCapabilities":{"image":true,"audio":true,"embeddedContext":true},"mcpCapabilities":{"http":true,"sse":true}}}`
`session/new` → `{"error":{"code":-32000,"message":"Gemini API key is missing or not configured."}}`.
Home : source du bundle (`process.env["GEMINI_CLI_HOME"] || join(os.homedir(), ".gemini")`) + comportement (`homes/gemini/.gemini/{installation_id,projects.json,tmp,history}` créés). Pas de `session/list` ni `resume` annoncés (seulement `close`).

**qwen 0.29.7** — `qwen --help` : `--acp  Starts the agent in ACP mode`.
Commande : `QWEN_HOME=D:/francois-spike/homes/qwen qwen --acp`.
`initialize` → `{"protocolVersion":1,"agentInfo":{"name":"qwen-code","version":"0.29.7"},"authMethods":[{"id":"openai",...,"_meta":{"type":"terminal","args":["--auth-type=openai"]}}],"agentCapabilities":{"loadSession":true,"sessionCapabilities":{"list":{},"resume":{}},...}}`
`session/new` → `{"error":{"code":-32000,"message":"Authentication required: Use /auth to sign in or configure a model first.","data":{"authMethods":[...]}}}`.
Home : source `qwenHome=process.env["QWEN_HOME"]` + comportement (`homes/qwen/{installation_id,model-registry.json,projects,skills…}` créés). Sous-commande `qwen auth` : « (removed) ». Stderr signale Node 24.21 « high temporary memory usage » (avertissement, non bloquant).

**codex-acp 0.16.0** — `codex-acp --help` : seule option `-c key=value` (config override) ; aucun flag ACP (le binaire *est* l'agent ACP). `codex --help` (0.155.1) : 0 occurrence d'« acp » (`app-server` expérimental existe, autre protocole).
Commande : `CODEX_HOME=D:/francois-spike/homes/codex codex-acp`.
`initialize` → `{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"promptCapabilities":{"image":true,"audio":false,"embeddedContext":true},"mcpCapabilities":{"http":true,"sse":false},"sessionCapabilities":{"list":{},"resume":{},"close":{}},"auth":{"logout":{}}},"authMethods":[chatgpt, env_var CODEX_API_KEY, env_var OPENAI_API_KEY],"agentInfo":{"name":"codex-acp","version":"0.16.0"}}`
`session/new` → `{"error":{"code":-32000,"message":"Authentication required"}}`.
Home : message d'erreur à l'essai avec dossier inexistant — « CODEX_HOME points to "…", but that path does not exist » — puis fichiers (`state_5.sqlite`, `skills/`…) créés dans le home relocalisé. Remarque : les réponses de ce serveur sérialisent `id` **après** `result` (ordre des clés JSON différent des autres) : parser par clé, jamais par position.

**claude-code-acp 0.16.2** — binaire dédié, aucun flag. Refuse de démarrer imbriqué dans Claude Code (`CLAUDECODE` doit être retiré de l'environnement du fils — à retenir pour Francois qui s'exécute lui-même sous ce genre d'env).
Commande : `CLAUDE_CONFIG_DIR=D:/francois-spike/homes/claude claude-code-acp`.
`initialize` → `{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"promptCapabilities":{"image":true,"embeddedContext":true},"sessionCapabilities":{"fork":{},"list":{},"resume":{}},...},"agentInfo":{"version":"0.16.2"},"authMethods":[{"id":"claude-login","description":"Run \`claude /login\` in the terminal"}]}`
`session/new` → **succès sans authentification** : `{"sessionId":…,"models":{availableModels,currentModelId},"modes":{availableModes:[default,acceptEdits,plan,dontAsk,bypassPermissions]}}` + notification `session/update` `available_commands_update`. (L'auth n'est exigée qu'au premier `session/prompt`, à confirmer.) Les modes annoncés (`default`, `acceptEdits`, `plan`, `dontAsk`, `bypassPermissions`) ressemblent aux `permissionMode` de Claude Code (correspondance exacte avec Francois non vérifiée).
Home : comportement (`homes/claude/{debug,todos}` créés).

## 3. Lecture transverse (ce que la capture prouve, rien de plus)

- **Enveloppe commune confirmée** : `initialize` → `agentCapabilities` + `authMethods` ; `session/new` → `result` ou erreur `-32000` « auth required ». Contrairement à la devinette « docs seules » de la spec grok (FR-11), ici l'enveloppe est **vue en direct** — mais uniquement la poignée de main.
- **Divergences à absorber dans un adaptateur générique** : (a) forme des `authMethods` (`id` simple, `type: env_var`, `_meta.type: terminal`) ; (b) l'auth peut être exigée dès `session/new` (grok, gemini, qwen, codex) ou différée (claude) ; (c) extensions propriétaires (`_x.ai/*`, `_meta`) ; (d) `sessionCapabilities` inégales (`list`/`resume`/`close`/`fork`) ; (e) ordre des clés JSON ; (f) pas toujours `agentInfo` (absent chez grok, qui met `agentVersion` dans `_meta`).
- **Dérive de version Grok** : la spec `multi-provider-grok` a été figée sur `grok` **1.0.5** ; le paquet npm courant est **1.0.106**. Le flux headless `streaming-json` vérifié en FR-11 n'a pas été re-capturé sur 1.0.106 (hors périmètre ici).

## 4. Tour authentifié Grok — résultats (capture réelle)

> Capture du 2026-12-09, `grok` 1.0.106, `grok agent stdio`, `GROK_HOME=D:/francois-spike/homes/grok` (login `grok login` fait par l'utilisateur ; compte gratuit, `subscription_tier: Free`, `auth_mode: Oidc`). Sonde : `D:/francois-spike/scripts/acp-grok-capture.mjs` (client ACP complet : `fs/read_text_file`, `fs/write_text_file`, `terminal/*`, `session/request_permission` implémentés). 7 prompts payants (le plafond visé était ~5 ; deux de plus ont servi à deviner le schéma de réponse aux questions, voir ligne 4) + 2 prompts parasites involontaires (voir ligne 6). Les runs `t4` et `t8q` (essais de réponse aux questions, mêmes conclusions que `t9q`) sont dans la capture brute hors repo mais pas dans la fixture.
> Fixture : `specs/research/fixtures/acp/grok-authenticated-turn.ndjson` — une ligne JSON par message : `{"run","dir":"c2a"|"a2c"|"meta","ms","msg"}` (`c2a` = client→agent, `a2c` = agent→client ; `meta` = annotation de la sonde). Runs : `t1` édition + permission acceptée, `t2` terminal + permission refusée, `t3` `session/set_mode` + question sans réponse, `t5` annulation, `t6load` `session/load`, `t7resume` `session/resume`, `t9q` sonde du schéma de réponse aux questions. Les rafales de `agent_thought_chunk`/`agent_message_chunk` sont tronquées à 4 par série (ligne `dir:"elided"`), le bruit `_x.ai/*` (announcements, settings, models, sessions/changed, queue/changed, session/setup) est compté mais omis.
> Séquence d'ouverture qui fonctionne : `initialize` → `authenticate {"methodId":"grok.com"}` (répond `{"result":{"_meta":{"auth_mode":"Oidc",…}}}`) → `session/new {cwd, mcpServers:[]}`. Sans `authenticate`, `session/new` répond toujours `-32000 Authentication required`. Après login, `authMethods` annonce `{"id":"cached_token","description":"Cached token from ~/.grok/auth.json"}` ; `grok.com` est quand même accepté (`cached_token` non essayé).

| # | Élément | Verdict | Preuve (extraits exacts de la fixture) |
|---|---|---|---|
| 1 | texte streamé | ✅ prouvé | `{"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Changed"}}, …}}` puis fin de tour : réponse à `session/prompt` `{"id":4,"result":{"stopReason":"end_turn","_meta":{…}}}`. Granularité : un chunk par token ; chaque notification porte `_meta.{eventId,chunkId,promptId,totalTokens}`. |
| 2 | appel d'outil | ✅ prouvé | Lecture : `{"sessionUpdate":"tool_call","toolCallId":"call-392b…-0","title":"read_file","rawInput":{"target_file":"<WORKDIR>/notes.txt"},"_meta":{"x.ai/tool":{"name":"read_file","kind":"read",…}}}` puis `tool_call_update` `{"kind":"read","locations":[{"path":…}]}` puis `{"status":"completed","content":[{"type":"content","content":{"type":"text","text":"1→alpha\nbeta\ngamma\n"}}]}`. Édition : `tool_call_update` `{"kind":"edit","title":"Edit `…/notes.txt`","content":[{"type":"diff","path":"…","oldText":"beta","newText":"BETA"}]}` puis `status:"completed"`. Le fichier a bien été modifié (`alpha/BETA/gamma`). Les outils avancent par `tool_call` (pending) → `tool_call_update` (détails) → `tool_call_update` (`status`), plus des notifications propriétaires `tool_call_delta_chunk` (arguments streamés). |
| + | `fs/*` côté client | ✅ prouvé | L'agent **appelle** les capacités client annoncées : `{"id":0,"method":"fs/read_text_file","params":{"sessionId":…,"path":"D:\\…\\notes.txt"}}` → `{"id":0,"result":{"content":"alpha\nbeta\ngamma\n"}}` ; l'édition fait lecture + `{"method":"fs/write_text_file","params":{…,"content":"alpha\nBETA\ngamma\n"}}` → `{"result":null}` (l'agent renvoie le **fichier entier**). Les chemins arrivent avec séparateurs mixtes (`\\` et `/`). |
| + | `terminal/*` côté client | ✅ prouvé | `echo hi` passe par le client : `terminal/create {command:"echo hi", env:[{name,value}…], …}` → `{"terminalId":"term-1"}`, puis `terminal/wait_for_exit`, `terminal/output`, `terminal/release`. Le client exécute donc réellement la commande (shell, env, cwd, sortie). `clientCapabilities.terminal` envoyé en booléen nu (`"terminal":true`), accepté. |
| 3 | demande de permission | ✅ prouvé (avec nuances) | Requête agent→client en mode par défaut, uniquement pour l'**édition** : `{"id":2,"method":"session/request_permission","params":{"sessionId":…,"toolCall":{"toolCallId":…,"kind":"edit","title":"Edit `…/notes.txt`","rawInput":{"variant":"SearchReplace","file_path":…,"old_string":"beta","new_string":"BETA"},…},"options":[{"optionId":"allow-edits-session","name":"Yes, allow edits in …/ and memory for this session","kind":"allow_always"},{"optionId":"allow-once","name":"Yes","kind":"allow_once"},{"optionId":"reject-once","name":"No, and tell Grok what to do differently","kind":"reject_once"}]}}`. **Accepté** (`t1`) : `{"result":{"outcome":{"outcome":"selected","optionId":"allow-edits-session"}}}` (ma sonde a pris la 1re option `allow*`, donc `allow_always`, pas `allow_once` seul) → `fs/write_text_file` suit, fichier modifié. **Refusé** (`t2`) : `{"result":{"outcome":{"outcome":"selected","optionId":"reject-once"}}}` → `tool_call_update {"status":"failed","content":[{…"text":"User rejected the execution for tool `search_replace`"}],"_meta":{"toolNotRun":"rejected"}}`, fichier **inchangé**. Nuances : (a) les outils en lecture seule (`read_file`, `grep`) et `echo hi` n'ont déclenché **aucune** requête (seulement `_x.ai/session_notification {"sessionUpdate":"pending_interaction","kind":"permission"}` puis `interaction_resolved`, résolus côté agent) ; (b) **un refus termine le tour** : la réponse à `session/prompt` est `{"stopReason":"cancelled"}` alors qu'aucun `session/cancel` n'a été envoyé. Une réponse `{"outcome":{"outcome":"cancelled"}}` est le format prévu par ACP pour l'abandon (implémentée dans la sonde, non exercée). |
| + | mode (`session/set_mode`) | ⚠️ partiel | `session/new` n'annonce **pas** de `modes` (seulement `configOptions` `model` et `reasoning_effort`). `{"method":"session/set_mode","params":{"sessionId":…,"modeId":"plan"}}` → `{"result":{}}` + `{"sessionUpdate":"current_mode_update","currentModeId":"plan"}` ; la requête de question suivante porte `"mode":"plan"`. Les ids de mode ne sont donc pas découvrables par le protocole (valeur `plan` connue par ailleurs ; autres ids non sondés). Pas de mode « bypass » vu côté ACP : il existe une commande slash `always-approve` (`available_commands_update`) et un champ `yolo:false` dans `_x.ai/sessions/changed`. Le comportement des permissions **en mode plan** n'a pas été testé. |
| 4 | question à l'utilisateur | ✅ prouvé (FRAN-16, §7) — ⚠️ partiel au moment du spike | Pas de mécanisme ACP standard, mais **une extension propriétaire réelle** : requête agent→client `{"id":0,"method":"_x.ai/ask_user_question","params":{"sessionId":…,"toolCallId":…,"questions":[{"question":"Do you prefer red or blue?","options":[{"label":"Red (Recommended)","description":"You prefer red."},{"label":"Blue","description":"You prefer blue."}],"multiSelect":null}],"mode":"default"}}`, précédée du `tool_call` `ask_user_question` (`_meta.x.ai/tool.kind:"ask_user"`) et de `pending_interaction {"kind":"question"}`. Sans méthode côté client (`-32601`) l'outil échoue proprement : `"Tool `ask_user_question` failed: Failed to reach the client for user question: Method not found: _x.ai/ask_user_question"` et l'agent continue. **Schéma de la réponse non trouvé** : le serveur rejette ce que j'ai deviné, mais ses erreurs désignent le contrat : `missing field `outcome``, puis `invalid type: map, expected variant identifier` (donc `outcome` est une **chaîne** variante), puis `unknown variant `answered`, expected one of `accepted`, `chat_about_this`, `skip_interview`, `cancelled``. Il manque les champs portés par `accepted` (la réponse choisie). La question n'a donc **jamais été répondue** avec succès pendant le spike. **Levé par FRAN-16 (2026-12-16) : `{"outcome":"accepted","answers":{"<texte de la question>":"<libellé ou texte libre>"}}`, voir §7.** |
| 5 | interruption | ✅ prouvé | `{"method":"session/cancel","params":{"sessionId":…}}` envoyé ~7 s après le prompt (récit de 600 mots en cours) → `_x.ai/session_notification {"sessionUpdate":"turn_completed","stop_reason":"cancelled","elapsed_ms":6969,"_meta":{"cancellationCategory":"MidTurnAbort"}}` puis, ~240 ms après le `cancel`, **la requête `session/prompt` pendante reçoit** `{"id":4,"result":{"stopReason":"cancelled","_meta":{"totalTokens":1823,"modelId":"grok-4.7","cancellationCategory":"MidTurnAbort"}}}`. Honoré, propre, la session reste utilisable. Le `_meta` d'un tour annulé ne contient que `totalTokens` (pas de `usage` détaillé). |
| 6 | reprise | ✅ prouvé | Nouveau processus, même `GROK_HOME` : `{"method":"session/load","params":{"sessionId":"<SESSION_ID_1>","cwd":"<WORKDIR>","mcpServers":[]}}` **rejoue** l'historique en `session/update` marqués `"_meta":{"isReplay":true}` : `user_message_chunk` (prompt utilisateur), `agent_thought_chunk`, `tool_call` (déjà `status:"completed"` avec `content`/diff), `agent_message_chunk`, puis `_x.ai/session/update {"sessionUpdate":"turn_completed",…"usage":{…}}`, et enfin la réponse `{"id":3,"result":{"models":{…},…}}` (**sans** `sessionId` : l'id est celui fourni). `session/resume` (même params) répond `{"result":{…}}` **sans rejeu** (≈1,3 s). Id de session minté par l'agent (UUID v7), persisté dans `GROK_HOME`, il survit au processus. Précision : la session rejouée contient 3 tours utilisateur car deux prompts parasites (`$P$G`, la variable d'environnement Windows `PROMPT` a fuité dans ma sonde lors d'un premier essai) ont été envoyés après `session/load` et répondus — ce qui prouve au passage qu'un `session/prompt` fonctionne après `session/load`. |
| 7 | usage tokens | ✅ prouvé | Trois endroits, sans `usage_update` ACP standard (0 occurrence). (a) **Réponse à `session/prompt`** : `{"stopReason":"end_turn","_meta":{"totalTokens":15370,"modelId":"grok-4.7","inputTokens":15331,"outputTokens":32,"cachedReadTokens":15232,"reasoningTokens":24,"usage":{"inputTokens":43651,"outputTokens":174,"totalTokens":43825,"cachedReadTokens":29440,"cacheCreationTokens":0,"reasoningTokens":94,"modelCalls":3,"apiDurationMs":4969,"costUsdTicks":441860000,"modelUsage":{"grok-4.7":{…}},"numTurns":3}}}`. Lecture : les champs de premier niveau = **dernier appel modèle** (taille du contexte courant), `usage` = **cumul du tour** sur ses 3 appels. (b) `_x.ai/session_notification {"sessionUpdate":"response_completed","usage":{"input_tokens":11948,"output_tokens":64,"cache_read_input_tokens":1152,"cache_creation_input_tokens":0,"reasoning_tokens":34}}` à chaque appel modèle. (c) `turn_completed.usage` (même cumul que (a)) et `_meta.totalTokens` sur **chaque** `session/update` (contexte courant en continu). Fenêtre de contexte : `_meta.totalContextTokens:256000` (`contextWindows:[256000,500000]`) dans la liste des modèles. `costUsdTicks` : coût fourni par l'agent, unité non documentée (441 860 000 pour ~44k tokens — probablement 1e-10 USD, à confirmer). Cache read/write présents. |
| + | thoughts | ✅ prouvé | `{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"The"}}` (token par token, ~50 par tour court) — répond à l'open question de la spec grok. |

### 4.1 Surprises et pièges relevés pendant la capture

- **`id: 0`** : les requêtes agent→client numérotent à partir de **0** (`{"id":0,"method":"fs/read_text_file"…}`) — un client qui teste `if (id)` les perdrait. Les ids sont des entiers, mais l'agent émet aussi une **réponse à un id chaîne que le client n'a jamais envoyé** (`{"id":"skills-reload","result":{"result":{"reloaded":1}}}`, 2 fois) : le routeur doit ignorer les réponses orphelines.
- **Réponses ordonnées différemment** : `authenticate` et `session/load` répondent après une rafale de notifications ; la réponse à `session/prompt` arrive **après** `turn_completed` et `_x.ai/session/prompt_complete`.
- **Bruit propriétaire important** : `_x.ai/announcements/update`, `_x.ai/settings/update`, `_x.ai/models/update`, `_x.ai/sessions/changed`, `_x.ai/queue/changed`, `_x.ai/session/setup`, `_x.ai/mcp_initialized`, `_x.ai/session_notification` (porteur de `tool_call_delta_chunk`, `pending_interaction`, `interaction_resolved`, `response_completed`, `turn_completed`, `retry_state`, `session_summary_generated`, `background_tasks`, `model_changed`). Les notifications propriétaires utilisent **deux** méthodes (`_x.ai/session_notification` en direct, `_x.ai/session/update` pendant un rejeu). `session/new` pèse ~10 ko (liste de modèles, commandes) ; `initialize` annonce `_meta.x.ai/hooks` (hooks bloquants `pre_tool_use`/`stop`/`subagent_stop`).
- **Limitation de débit** : compte gratuit → `retry_state {"type":"retrying","attempt":1,"max_retries":15,"reason":"API error (status 429 Too Many Requests)…"}` ; l'agent réessaie seul (jusqu'à 15 fois) et le tour finit quand même.
- **Un refus termine le tour en `cancelled`** (voir ligne 3) : il faut distinguer côté Francois « annulé par l'utilisateur » de « annulé parce que refusé ».
- La commande `session/set_mode` accepte `plan` alors qu'aucun mode n'est annoncé ; `session/new` ne renvoie pas de `modes`.
- `session/new` après `authenticate` renvoie `sessionId`, `models`, `configOptions` (sélecteurs `model` et `reasoning_effort`) et `_meta` (`isGitRepo`, `gitRoot`, `x.ai/sessionConfig`…) ; `models.availableModels[].\_meta` porte `totalContextTokens`, `reasoningEfforts`, `contextWindows`.

### 4.2 Ce que le core de Francois devra implémenter (client ACP)

1. **Client complet** : répondre à `fs/read_text_file` (avec `line`/`limit` optionnels) et `fs/write_text_file` (fichier entier) **et** `terminal/create|output|wait_for_exit|kill|release` si `clientCapabilities` les annonce — l'agent s'en sert réellement (édition, shell). Alternative : ne pas les annoncer et laisser l'agent faire ses E/S (non testé : peut changer le comportement des permissions et de l'affichage de diff).
2. **Routeur JSON-RPC bidirectionnel** : ids numériques à partir de 0, réponses orphelines à ignorer, ordre des clés non garanti, notifications propriétaires à filtrer par préfixe `_x.ai/`.
3. **Pile de permissions** : `session/request_permission` → carte d'approbation Francois ; options `allow_always` / `allow_once` / `reject_once` à mapper sur les cartes ; réponse `{"outcome":{"outcome":"selected","optionId":…}}` ou `{"outcome":{"outcome":"cancelled"}}`. Prévoir que le refus finit le tour avec `stopReason:"cancelled"`.
4. **Questions** : gérer l'extension `_x.ai/ask_user_question` (carte `session-questions` existante) — **tant que le schéma `accepted` n'est pas établi** (voir §5, condition C1), répondre `-32601` fait échouer l'outil proprement mais prive l'agent de la réponse.
5. **Usage** : lire `session/prompt`.`result._meta` (contexte courant en champs de 1er niveau, cumul du tour dans `usage`) ; pas de `usage_update` à attendre.
6. **Cycle de vie** : `authenticate` explicite avant `session/new` ; l'id de session est minté par l'agent ; reprise par `session/resume` (sans rejeu, pour l'UI déjà persistée par Francois) ou `session/load` (avec rejeu `isReplay`, à ignorer ou à rejouer dans la transcription) ; `session/cancel` en notification ; kill de l'arbre de processus à la fermeture (`taskkill /T /F` sur Windows — `grok.cmd` lance un shell + node + exe).
7. **Isolation** : toujours `GROK_HOME` par compte ; ne jamais s'appuyer sur `~/.grok`.

### Étapes de login (historique)

Login Grok effectué par l’utilisateur avec `GROK_HOME` relocalisé ; les étapes ci-dessous restent valables pour les 4 autres CLIs.

Git Bash, depuis un shell où `D:/francois-spike/cli/<nom>/node_modules/.bin` est dans le `PATH`, ou en appelant les `.cmd` directement :

```bash
# grok  (priorité : décide MP-5)
GROK_HOME=D:/francois-spike/homes/grok  D:/francois-spike/cli/grok/node_modules/.bin/grok.cmd login            # navigateur ; --device-auth si sans navigateur
# puis capture : le script doit envoyer authenticate {methodId:"grok.com"} avant session/new

# codex-acp (ChatGPT) — utiliser le codex 0.155.1 installé, avec le même CODEX_HOME
CODEX_HOME=D:/francois-spike/homes/codex  codex login
#   ou, sans login : CODEX_API_KEY=… / OPENAI_API_KEY=… (authMethods env_var)

# gemini — pas de sous-commande login : lancer l'UI une fois et choisir la méthode, ou clé d'API
GEMINI_CLI_HOME=D:/francois-spike/homes/gemini  D:/francois-spike/cli/gemini/node_modules/.bin/gemini.cmd      # puis /auth
#   ou : GEMINI_API_KEY=…

# qwen — `qwen auth` est supprimé ; passer par l'UI (/auth) ou une clé OpenAI-compatible
QWEN_HOME=D:/francois-spike/homes/qwen  D:/francois-spike/cli/qwen/node_modules/.bin/qwen.cmd                   # puis /auth
#   ou : OPENAI_API_KEY=… (+ OPENAI_BASE_URL/modèle selon fournisseur)

# claude-code-acp — authMethod « claude-login »
CLAUDE_CONFIG_DIR=D:/francois-spike/homes/claude  claude   # puis /login   (retirer CLAUDECODE de l'env lors des sondes)
```

⚠ Un login Grok consomme un compte réel : utiliser un compte de test ou accepter la facturation ; ne jamais mettre `D:/francois-spike/homes/*` dans git (contiendra des jetons).

## 5. Décision — **FINALE** : ACP retenu pour MP-5 (GO conditionnel)

**Décision : MP-5 est maintenu comme « adaptateur ACP générique, Grok en premier client », et `grok agent stdio` remplace le headless `streaming-json` comme transport de Grok.** Le repli « descripteur + transport headless générique » **n'est pas activé**.

Critère de bascule fixé au §5 provisoire (les trois points exigés, prouvés en direct sur `grok agent stdio` 1.0.106) :

| Critère | Résultat | Preuve |
|---|---|---|
| `session/request_permission` répondable | ✅ | requête reçue, options `allow_always`/`allow_once`/`reject_once`, réponse `selected` acceptée (fichier modifié) et refus honoré (fichier inchangé, `toolNotRun:"rejected"`) — §4 ligne 3 |
| `session/cancel` honoré | ✅ | `stopReason:"cancelled"` sur le `session/prompt` pendant ~240 ms après la notification — §4 ligne 5 |
| usage exploitable | ✅ | `result._meta` du prompt : contexte courant + cumul du tour (entrée, sortie, cache lecture/écriture, raisonnement, appels modèle, coût), fenêtre de contexte 256 000 dans la liste des modèles — §4 ligne 7 |

Éléments en plus qui renforcent le GO : streaming de texte et de réflexion token par token, `tool_call`/`tool_call_update` avec `kind` + diffs structurés, `session/load` avec rejeu, `session/resume`, appels réels de l'agent vers les `fs/*` et `terminal/*` du client (donc Francois garde la main sur l'exécution), `loadSession` + id de session minté par l'agent persisté dans le `GROK_HOME` relocalisé (le piège `-s <id>` du headless disparaît).

**Conditions et points ouverts (n'invalident pas le GO, à traiter dans FRAN-7)** :

- **C1 — réponse aux questions — LEVÉE par FRAN-16 (§7).** *Texte d'origine :* L'agent émet bien une requête dédiée `_x.ai/ask_user_question` (extension propriétaire, hors ACP), mais le schéma de réponse n'a pas été établi : `{"outcome": "accepted" | "chat_about_this" | "skip_interview" | "cancelled", …}` avec des champs `accepted` inconnus. À lever par une sonde de plus (essayer `{"outcome":"accepted","answers":…}` / `"selected"`/`"answer"` — l'erreur de désérialisation nomme le champ manquant à chaque essai, ~1 prompt par 2 tentatives) **avant** de figer la spec FRAN-7. Si le schéma s'avère inaccessible, la dégradation est propre (`-32601` → l'outil échoue, l'agent continue) mais la fonctionnalité « questions » de `session-questions` ne serait pas assurée pour Grok.
- **C2 — « générique » = noyau ACP + couche d'extensions par agent.** Le noyau (initialize, authenticate, session/new|load|resume|prompt|cancel, request_permission, fs/*, terminal/*, `session/update`) est standard ; tout le reste est propriétaire et abondant côté Grok (`_x.ai/*`, usage dans `_meta`, questions, modèles, hooks). L'adaptateur doit avoir une table de capacités/extensions par agent, pas un simple parseur. L'usage n'est notamment **pas** dans un `usage_update` standard.
- **C3 — la généralité n'est prouvée que sur Grok.** gemini, qwen, codex-acp et claude-code-acp n'ont toujours que leur handshake (§2) : leurs permissions, annulation, usage et reprise restent **non vérifiés**. Le périmètre MP-5 « Grok migré dessus » est justifié ; la promesse « tout CLI ACP » doit rester une hypothèse à valider CLI par CLI (login requis pour chacun).
- **C4 — comportement de permission à finir de caractériser** : seules les éditions ont déclenché une requête en mode par défaut ; `plan` accepté par `session/set_mode` mais ses effets sur les permissions et les modes réellement disponibles ne sont pas annoncés par le protocole ; un refus termine le tour en `cancelled`.
- **C5 — le headless `streaming-json` reste en repli jusqu'à la parité questions** (C1), puis peut être retiré. *C1 étant levée (§7), FRAN-7 retire le headless : `adapter/grok/{wire,translate,runner}.rs` supprimés.*
- **Isolation et robustesse** (inchangé) : `GROK_HOME` par compte ; neutraliser le leader partagé (`--leader-socket` dédié, ou équivalent — `--no-leader` n'a pas été re-vérifié sur cette version) ; arbre de processus à tuer à la fermeture ; paquets Zed dépréciés → re-sonder les noms `@agentclientprotocol/*` avant de figer ; `grok` bouge vite (1.0.5 → 1.0.106), épingler la version testée et re-capturer la fixture à chaque montée.

## 6. Annexe

- Fixtures : `specs/research/fixtures/acp/{grok,gemini,qwen,codex-acp,claude-code-acp}-handshake.ndjson` (stdout de l'agent uniquement ; les requêtes envoyées sont celles du §1). `grok-authenticated-turn.ndjson` : les deux sens, format décrit en tête du §4, scrubbée (e-mail, team_id, chemins, ids de session → `<SESSION_ID_n>`, signatures opaques).
- Effet de bord à connaître : lancer `grok` **avant** d'avoir posé `GROK_HOME` a fait décompresser `grok-1.0.106.exe` dans le vrai `~/.grok/bin` (le bootstrap npm y dépose son binaire) ; aucun identifiant n'a été lu ni modifié.
- Sources hors repo : `D:/francois-spike/` (`cli/`, `homes/`, `scripts/acp-probe.mjs`, `scripts/acp-grok-capture.mjs` = client de capture authentifié, `scripts/build-fixture.mjs` = scrub, `work/capture-raw.ndjson` = capture brute NON scrubbée, contient l’e-mail du compte : ne jamais la copier).
- **Scrub complémentaire (FRAN-7, 2026-12-16)** : avant le commit dans le dépôt, `grok-authenticated-turn.ndjson` et `grok-handshake.ndjson` portaient encore le nom d'hôte de la machine (→ `<HOSTNAME>`) et l'identifiant d'agent persistant du `GROK_HOME` (`agent_id`, → `<AGENT_ID>`). Les deux ont été remplacés ; aucune autre donnée personnelle (e-mail, team_id, chemins utilisateur, jeton) n'a été trouvée.

## 7. FRAN-16 — réponse à `_x.ai/ask_user_question` (schéma établi)

> 2026-12-16 · `grok` 1.0.106, `grok agent stdio`, même `GROK_HOME` que le spike (le jeton était encore valide). **2 prompts** au total. Fixture scrubée : `fixtures/acp/grok-ask-user-question.ndjson` (runs `q1`, `q2` ; même format que §4 ; seuls les échanges utiles aux questions sont gardés, réponses `initialize`/`authenticate`/`session/new` élidées). Sonde : un client ACP minimal hors dépôt qui répond aux `_x.ai/ask_user_question` successifs par une liste de candidats ; l'agent relance l'outil après un échec, donc un seul prompt teste plusieurs formes.

**1. Lecture du binaire.** Le CLI n'a pas de bundle JS (l'npm n'est qu'un bootstrap qui décompresse `grok.exe`, Rust). Les chaînes serde du binaire donnent la forme : `AskUserQuestionExtRequest` `toolCallId` `questions` … `answers` `chat_about_this` `partial_answers` `skip_interview`, et le résultat structuré `AnsweredQuestion` `question` `descriptions` `multiSelect` `picked` `typed`.

**2. Aller-retour réel — `q1`** (« Do you prefer red or blue? »), réponses du client et erreur renvoyée par l'agent, dans l'ordre :

| Réponse envoyée | Résultat de l'outil |
|---|---|
| `{"outcome":"accepted"}` | `failed` — `missing field `answers`` |
| `{"outcome":"accepted","answers":42}` | `failed` — `invalid type: integer `42`, expected a map` |
| `{"outcome":"accepted","answers":[{"question":…,"picked":["Red"]}]}` | `failed` — `invalid type: sequence, expected a map` |
| `{"outcome":"accepted","answers":{"Do you prefer red or blue?":"Red"}}` | **`completed`** |

Extrait brut du `tool_call_update` final :

```json
{"sessionUpdate":"tool_call_update","status":"completed","content":[{"type":"content","content":{"type":"text","text":"User has answered your questions: \"Do you prefer red or blue?\"=\"Red\". You can now continue with the user's answers in mind."}}],"rawOutput":{"type":"AskUserQuestion","UserAnswered":{"message":"…","answers":[{"question":"Do you prefer red or blue?","options":["Red","Blue"],"descriptions":["Prefer red","Prefer blue"],"picked":["Red"]}]}}}
```

L'agent a ensuite répondu `"Red"` et le tour s'est terminé en `end_turn`.

**3. `q2`** (deux questions dans un appel, la 2e `multiSelect:true`) — toutes acceptées :

| Réponse envoyée | Texte rendu au modèle |
|---|---|
| `{"outcome":"accepted","answers":{"Which colour?":"Red","Which pets?":["Cats","Dogs"]}}` | `"Which colour?"="Red", "Which pets?"="Cats, Dogs"` — `picked:["Cats","Dogs"]` dans `rawOutput` |
| `{"outcome":"accepted","answers":{"Which colour?":"A colour of my own","Which pets?":"Cats, Dogs"}}` | `"Which colour?"="A colour of my own", "Which pets?"="Cats, Dogs"` (texte libre accepté) |
| `{"outcome":"chat_about_this","partial_answers":{"Which colour?":"Red"}}` | « The user wants to clarify these questions … Answer: Red … (No answer provided) » |
| `{"outcome":"skip_interview"}` | « The user has indicated they have provided enough answers for the plan interview … » |
| `{"outcome":"cancelled"}` | « User declined to answer the questions. Continue with the task using your best judgment … » |

**Schéma retenu** (réponse JSON-RPC à la requête agent→client `_x.ai/ask_user_question`) :

```ts
type AskUserQuestionResponse =
  | { outcome: 'accepted'; answers: Record<string /* texte exact de la question */, string | string[]> }
  | { outcome: 'chat_about_this'; partial_answers?: Record<string, string | string[]> }
  | { outcome: 'skip_interview' }
  | { outcome: 'cancelled' };
```

La valeur est un libellé d'option (l'agent le reconnaît et le range dans `picked`) ou un texte libre ; pour une question `multiSelect`, un tableau de libellés **ou** la chaîne `"A, B"` sont acceptés.

**Correspondance avec les cartes de question de Francois** (`session-questions`, `contract/common.ts` `SessionQuestion` / `session_answer_question`) :

| Grok (`params.questions[i]`) | Carte Francois |
|---|---|
| `question` | `question` (et clé de la map de réponses, identique des deux côtés) |
| `options[].label` / `.description` | `options[].label` / `.description` (le suffixe `(Recommended)` reste dans le libellé, comme pour Claude Code) |
| `multiSelect: true \| false \| null` | `multiSelect` (`null` → `false`) |
| — | `header` : vide (Grok n'en envoie pas) |
| `toolCallId` | sert à masquer la carte d'outil `ask_user_question` doublon ; la carte de question a son propre `blockId` |

| Action dans Francois | Réponse envoyée à Grok |
|---|---|
| Répondre (`session_answer_question`, map `question → réponse`, multi-sélection jointe par `", "`) | `{"outcome":"accepted","answers":{…}}` ; une réponse multi-sélection dont chaque morceau est un libellé connu part en tableau, sinon la chaîne telle quelle |
| Annuler / tour interrompu / session fermée | `{"outcome":"cancelled"}` |
| `chat_about_this`, `skip_interview` | non exposés (aucune carte Francois ne les porte) |

## 8. FRAN-7 — client sans `fs` ni `terminal`, et adaptateur réel

> 2026-12-16 · `grok` 1.0.106. Fixture `fixtures/acp/grok-client-io-off.ndjson` (run `p3`, 1 prompt).

**Question** : §4.2 point 1 laissait ouverte l'alternative « ne pas annoncer `fs`/`terminal` et laisser l'agent faire ses E/S ». Elle compte : en implémentant `terminal/*`, Francois exécuterait lui-même les commandes de l'agent, **hors du sandbox Grok** (qui confine le processus agent), et la règle de qualité `native-tool-executor` interdit que Francois exécute un appel d'outil d'un provider.

**Sonde** : `initialize` avec `clientCapabilities: {fs:{readTextFile:false,writeTextFile:false}}` (pas de `terminal`), mode par défaut, prompt « change `beta` en `BETA` dans notes.txt, puis lance `echo hi` ».

**Résultat** : Grok liste le dossier, cherche, lit, puis envoie quand même `session/request_permission` pour l'édition (`kind:"edit"`, options `allow_always`/`allow_once`/`reject_once`) ; après `allow_once`, `tool_call_update` porte le diff (`{"type":"diff","path":…,"oldText":"beta","newText":"BETA"}`) et `status:"completed"` ; `echo hi` s'exécute côté agent (sortie `hi` dans le `tool_call_update`). Le fichier est modifié. **Aucune** requête `fs/*` ni `terminal/*` n'est émise.

**Décision (FRAN-7)** : l'adaptateur n'annonce ni `fs` ni `terminal` et répond `-32601` si un agent les appelle quand même. Écart assumé au ticket, qui demandait d'implémenter ces méthodes côté client.

**Adaptateur réel** : le test ignoré `live_grok_turn_asks_and_the_approval_reaches_the_cli` (`src-tauri/src/session/adapter/acp/tests.rs`) a passé une fois contre le vrai CLI via le lanceur de production et l'argv réel (`grok --sandbox workspace --no-auto-update agent --no-leader -m grok-4.6 stdio`). Séquence observée : `capabilities`, ancre (UUID v7 minté par Grok), réflexion, texte, carte `Edit`, carte d'approbation, `allow-once` renvoyé, fichier modifié, usage (`totalTokens` 22170), `finished`.

**Run `p4` (même fixture, 1 prompt)** : mode par défaut, argv réel de Francois (`--sandbox workspace --no-auto-update agent --no-leader -m grok-4.6 stdio`), prompt « lance `echo x > f.txt` ». Grok envoie `session/request_permission` avec `toolCall.kind:"execute"`, `title:"Execute \`echo x > f.txt\`"` et `rawInput.variant:"Bash"` : **une commande qui écrit demande l'approbation** en mode par défaut. Seules les commandes jugées en lecture seule par Grok (`echo hi` du run `p3`, `read_file`, `grep`, `list_dir`) passent sans carte. C'est ce qui justifie `default → workspace` (FRAN-7) : le sandbox borne l'écriture au dossier de travail, et chaque écriture (édition ou commande) passe par une carte.

**Reprise d'un id inconnu (sans prompt)** : `session/resume` (et `session/load`) sur un UUID que Grok ne connaît pas répond `{"code":-32603,"message":"Path not found.","data":{"code":"FS_NOT_FOUND",…}}` et la connexion reste utilisable (`session/new` réussit ensuite). Une session enregistrée par l'ancien transport headless (ancre = id de session Francois) tombe donc dans le repli `ResumeDegraded` + nouvelle session Grok si Grok ne la retrouve pas. Qu'il la retrouve (le headless rangeait ses sessions dans le même `GROK_HOME`) n'est **pas vérifié**.

**Coût total des sondes FRAN-16 + FRAN-7** : 7 prompts réels (`q1`, `q2`, `p3`, `p4`, et 3 exécutions du test live de l'adaptateur — 2 réussies, 1 qui a dépassé le délai du harnais pendant que Grok réessayait après des 429 du compte gratuit).
