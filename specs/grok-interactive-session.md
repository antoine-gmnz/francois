---
id: grok-interactive-session
title: "05 · Sessions Grok interactives"
status: shipped
branch: feat/FRAN-7-mp5-acp-adapter
created: 2026-09-17
depends_on: [process-native-capabilities, multi-provider-grok, session-questions, permission-guardrails]
reviewed_base:
reviewed_digest:
design_files: []
---

# 05 · Sessions Grok interactives

> Fermée par **MP-5 (FRAN-7)**, 2026-12-16, sur la branche `feat/FRAN-7-mp5-acp-adapter`. La cible du
> draft du 2026-09-17 est atteinte par l'adaptateur ACP générique ; ce document dit ce qui a été livré,
> sur quelles preuves, et ce qui reste ouvert. Les preuves sont versionnées dans
> `specs/research/acp-transport.md` et `specs/research/fixtures/acp/`.
> Programme : [provider-capability-parity](provider-capability-parity.md), phase 2.
>
> **Statut — MP-7 (FRAN-9), 2026-12-16 : `shipped` via MP-5 (PR #288, empilée, pas encore sur `main`).**
> Aucun repli headless n'a été gardé : le transport `grok -p --output-format streaming-json` est
> supprimé (`src-tauri/src/session/adapter/grok/mod.rs`), puisque le schéma de
> `_x.ai/ask_user_question` a été obtenu (FRAN-16, `specs/research/acp-transport.md`). Le seul
> « repli » est celui de la **reprise** (FR-6) : une session enregistrée par l'ancien transport, que
> Grok ne connaît pas, repart sur une nouvelle session Grok avec une notice (test
> `a_session_saved_by_the_headless_transport_reanchors_on_a_fresh_grok_session`, commit `1a8d1645`).
> Restent ouverts, et écrits : l'essai manuel dans l'application (§9, §10).

## 1. Summary

Grok tourne sur `grok agent stdio` (ACP) au lieu du mode headless : ses demandes de permission et ses
questions arrivent sur les cartes existantes de Francois, la réponse repart au CLI, l'arrêt et la
reprise passent par le protocole.

## 2. Goals & non-goals

- **Fait** : capture authentifiée de `grok agent stdio` 1.0.106 (spike FRAN-2, FRAN-16, FRAN-7) puis
  intégration ; texte, réflexion, outils, permissions, questions et annulation reliés aux vues communes ;
  compte (`GROK_HOME` par compte), sandbox OS et reprise préservés.
- **Non-goals** : aucun nouveau provider ; pas de règle permanente (« toujours autoriser ») pour Grok —
  les règles restent celles de Claude Code ; `chat_about_this` / `skip_interview` (réponses propres à
  Grok) n'ont pas de carte ; pas de pièces jointes images sur ce transport (parité avec l'ancien).

## 3. User stories / flows

- Une session Grok en mode `default` veut modifier un fichier : la carte d'approbation s'affiche
  (Allow once / Deny once, clavier et souris comme pour Claude Code). Allow → Grok applique la
  modification ; Deny → Grok ne la fait pas et termine son tour proprement.
- Grok pose une question (`ask_user_question`) : la carte de question s'affiche ; la réponse
  (option, multi-sélection ou texte libre) est rendue à Grok, qui continue avec.
- Stop pendant un tour : Grok reçoit `session/cancel`, toute carte ouverte est annulée, le tour finit.
- Réouverture d'une session : la session Grok est reprise (`session/resume`) ; si Grok ne la connaît
  pas, une nouvelle session démarre et l'utilisateur en est averti.

## 4. Functional requirements

Spécifiées en détail dans l'amendement MP-5 en tête de [multi-provider-grok](multi-provider-grok.md) ;
résumé :

- **FR-1** Un processus `grok … agent --no-leader … stdio` par session, réutilisé entre les tours ;
  relancé (puis session reprise) si le modèle, l'effort ou le mode de permission change.
- **FR-2** Le client n'annonce ni `fs` ni `terminal` : Grok exécute ses outils lui-même, dans son
  sandbox ; toute requête `fs/*` / `terminal/*` reçoit `-32601`.
- **FR-3** `session/request_permission` → carte d'approbation (`allowOnce` / `denyOnce`), réponse
  choisie par `kind` (`allow_once` / `reject_once`) ; `acceptEdits`/`auto` approuvent seuls les
  éditions ; `bypassPermissions` ajoute `--always-approve`.
- **FR-4** `_x.ai/ask_user_question` → carte de question ; réponse
  `{"outcome":"accepted","answers":{…}}`, `{"outcome":"cancelled"}` sur arrêt/fermeture.
- **FR-5** `session/cancel` sur Stop ; les demandes ouvertes sont d'abord répondues `cancelled`.
- **FR-6** L'ancre de reprise est l'id minté par Grok ; reprise par `session/resume`, à défaut
  nouvelle session + `ResumeDegraded`.
- **FR-7** `permissions` est une capacité Grok *live-only* (elle exige la connexion).

## 5. API contract

`contract/multi-provider-grok.ts` décrit le fil ACP réel (enveloppe, requêtes, notifications, réponses
de permission et de question, usage) ; `contract/multi-provider-seam.ts` porte la capacité
`permissions` live-only de Grok. `contract/session-engine.ts`, `session-questions.ts` et
`permission-guardrails.ts` sont inchangés : Grok réutilise leurs événements et canaux
(`francois:permissions:decide`, `francois:session:answerQuestion`) tels quels.

## 6. Data & state

Persistance inchangée à l'octet (`agentRuntime: "grok"`, `protocol: "openai"`, `Account.kind:
"grok-cli"`). Seule la valeur de l'ancre de reprise change de nature (id minté par Grok au lieu de l'id
de session Francois) ; une ancre ancienne est gérée par FR-6. Le processus est la propriété de la
session (`SessionRuntimeBinding`), libéré à la fermeture ou à la perte de connexion.

## 7. Edge cases & errors

- Processus mort pendant un tour → `ConnectionClosed` (tour en échec, binding libéré) ; mort au repos →
  relance au tour suivant.
- Refus de permission → Grok termine en `cancelled` sans `session/cancel` : fin propre, pas d'échec.
- Requête de permission sans option répondable → répondue `cancelled` immédiatement.
- Réponses à des ids jamais envoyés (`"skills-reload"`) ignorées ; ids agent à partir de 0.
- 429 du compte gratuit : Grok réessaie seul ; un échec final remonte en `UsageLimit`.
- Windows : pas de sandbox Grok (notice FR-27 conservée).

## 8. Design brief

Aucune UI nouvelle : cartes d'approbation et de question existantes ; Grok n'offre que « une fois ».

## 9. Acceptance criteria

- [x] Les payloads implémentés correspondent à des captures réelles versionnées —
      `specs/research/fixtures/acp/grok-{authenticated-turn,ask-user-question,client-io-off}.ndjson`,
      rejouées par `src-tauri/src/session/adapter/acp/tests.rs`.
- [x] Les réponses et refus sont appliqués par Grok, pas seulement dans l'UI — test live
      `live_grok_turn_asks_and_the_approval_reaches_the_cli` (fichier réellement modifié après Allow) ;
      refus : run `t2` (fichier inchangé, `toolNotRun:"rejected"`).
- [x] Chaque garantie dépendante de l'OS est correctement annoncée — notice Windows conservée ; sandbox
      par mode documenté dans le contrat.
- [x] Les payloads/contrôles nécessaires sont étayés par code, documentation officielle et captures
      réelles — schéma de `ask_user_question` lu dans le binaire puis confirmé par 2 prompts (FRAN-16).
- [ ] Les régressions sur shell, git/diff, worktrees, layout, notifications et continuité — couvertes
      par la suite existante (vitest + cargo test verts) et les tests de l'adaptateur ; **essai réel dans
      l'application non fait** (voir §10).
- [x] §5 complet.

## 10. Open questions

- **Essai manuel dans l'app** (carte d'approbation affichée dans la fenêtre, réponse au CLI) : non fait
  dans FRAN-7 ; couvert par le test d'intégration via `application::decide_permission` et par le test
  live sur le vrai CLI.
- **Reprise d'une session créée par l'ancien transport headless** : que Grok retrouve une session
  headless par `session/resume` n'est pas vérifié en réel. Le repli l'est : sur un id inconnu, Grok
  répond `-32603 Path not found.` et reste utilisable (sondé en réel) ; le test
  `a_session_saved_by_the_headless_transport_reanchors_on_a_fresh_grok_session` passe par la vraie
  projection (notice `ResumeFailed`, ancre remplacée par la session Grok).
- **`session/set_mode plan`** : accepté par Grok, effet sur ses permissions non caractérisé (spike C4) ;
  le sandbox `read-only` reste la garantie.
- **Coût** : `costUsdTicks` non lu (unité non documentée).

## Remediation

(Vide ; aucune revue.)
