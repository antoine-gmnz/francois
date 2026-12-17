---
id: provider-capability-parity
title: Functional parity across integrated runtimes
status: abandoned
branch:
created: 2026-09-17
depends_on: []
reviewed_base:
reviewed_digest:
design_files: []
---

# Parité fonctionnelle entre moteurs intégrés

> **Décision MP-7 (FRAN-9), 2026-12-16 — abandonné (programme dissous).** L'epic FRAN-1 a fixé la forme de toute
> parité restante : une **méthode par défaut du trait `SessionAdapter`** (le comportement de Claude
> Code) **+ une surcharge par runtime**, ou une donnée du `ProviderDescriptor`. Le découpage en seize
> lots ordonnés ne pilote donc plus rien : chaque lot porte désormais sa propre décision, en tête de
> sa spec, et ceux qui restent sont un backlog indépendant, **hors périmètre de l'epic** (décidé, pas
> implémenté). La table du §4 est gardée comme trace du découpage du 2026-09-17.
>
> | Lot | Décision | Point d'extension / raison |
> | --- | --- | --- |
> | 01 [codex-model-catalog](codex-model-catalog.md) | livré (`shipped`, #136) | surcharge Codex de `model_catalog` |
> | 02 [provider-model-catalogs](provider-model-catalogs.md) | garder — défaut + surcharge | `model_catalog` ; manquent Claude par compte et `/models` des endpoints |
> | 03 [provider-effective-capabilities](provider-effective-capabilities.md) | fusionné → `process-native-capabilities` | capacités = données du descripteur + instantané live, une seule matrice |
> | 04 [codex-interactive-session](codex-interactive-session.md) | non retrié par MP-7 | livré de fait par `codex-process-adapter` (App Server natif) |
> | 05 [grok-interactive-session](grok-interactive-session.md) | livré (`shipped`, MP-5 / FRAN-7) | adaptateur ACP générique, sans repli headless |
> | 06 [provider-agent-observation](provider-agent-observation.md) | fusionné → `provider-agent-control` | mêmes points d'extension que le contrôle |
> | 07 [provider-agent-control](provider-agent-control.md) | garder — défaut + surcharge | `subagent_dispatch_prompt`, `owns_subagent_lifecycle` |
> | 08 [capability-registry](capability-registry.md) | abandonné | chaque CLI possède ses capacités ; pas de second registre |
> | 09 [provider-mcp-runtime](provider-mcp-runtime.md) | garder, réduit — défaut + surcharge | `resource`, `native_mcp_trust` ; client MCP de la boucle François abandonné |
> | 10 [provider-workflow-runtime](provider-workflow-runtime.md) | fusionné → `orchestrator` | `workflows` est propre à Claude ; l'orchestration portable existe |
> | 11 [provider-tool-parity](provider-tool-parity.md) | abandonné | ne concerne que la boucle François ; pas de nouveau harnais |
> | 12 [provider-settings-parity](provider-settings-parity.md) | garder — défaut + surcharge | `apply_settings`, `help_entries`, `own_slash_menu` |
> | 13 [provider-session-continuity](provider-session-continuity.md) | garder — défaut + surcharge | `compacts_as_turn` ; `native_continuity` du descripteur |
> | 14 [provider-usage-metrics](provider-usage-metrics.md) | garder — défaut + surcharge | `usage_probe` |
> | 15 [provider-input-parity](provider-input-parity.md) | garder — nouvelle méthode par défaut + surcharge | aucune méthode aujourd'hui ; défaut = chemin `session-attachments` |
> | 16 [provider-remote-continuity](provider-remote-continuity.md) | garder, réduit — défaut + surcharge | `remote_control` ; adoption cloud propre à Claude |

> Programme de suivi, non dispatchable comme une feature monolithique. Construire les specs enfants gelées, pas ce document.
> Périmètre confirmé le 2026-09-17 ; découpage/ordre délégués par l'utilisateur avec exigence d'un ticket Obsidian par lot.

## 1. Summary

François doit offrir les mêmes informations et actions avec Claude Code, Codex, Grok et sa propre boucle sur endpoints compatibles, dans les limites réelles prouvées. Intégrer les capacités natives et compléter les manques réalisables. La référence Claude est vérifiée : une action locale fictive ne constitue pas un comportement à reproduire.

## 2. Goals & non-goals

Modèles/efforts/réglages, outils et restitution, permissions/questions, sous-agents observables et contrôlables, MCP, skills, workflows, contexte/consommation/quotas, pièces jointes et continuité. Les services remote/cloud font l'objet d'un ticket d'investigation explicite. Conserver les surfaces communes git/diff/shell/worktrees/layout/notifications.

Hors périmètre : égaliser la qualité intrinsèque des modèles, afficher une capacité fictive, ajouter des providers ou appeler « limite provider » un manque de l'adaptateur. Aucun lot différé n'est une exclusion du programme.

## 3. User stories / flows

L'utilisateur choisit son compte, retrouve les capacités et actions disponibles, suit et contrôle les agents, utilise ses ressources et reprend son travail. Les mêmes actions ont la même signification ; les différences réelles sont expliquées au point d'usage. Les flows précis vivent dans les specs enfants.

## 4. Functional requirements

Une capacité est livrée uniquement après vérification de son effet et de sa restitution. Une action qui ne fait que modifier la présentation n'est pas une exécution réussie. Toute capacité du périmètre a un propriétaire ci-dessous. Une inconnue conserve son travail d'investigation jusqu'à une conclusion prouvée.

| Phase | Livraison / spec | Statut à la création | Dépendances du programme |
| --- | --- | --- | --- |
| 1 | [01 · Catalogue Codex et efforts complets](codex-model-catalog.md) | frozen | intégrations existantes |
| 1 | [02 · Catalogues Claude, Grok et endpoints](provider-model-catalogs.md) | draft | `codex-model-catalog` |
| 1 | [03 · Capacités effectives par action](provider-effective-capabilities.md) | draft | `codex-model-catalog` |
| 2 | [04 · Sessions Codex interactives](codex-interactive-session.md) | draft | `provider-effective-capabilities` |
| 2 | [05 · Sessions Grok interactives](grok-interactive-session.md) | draft | `provider-effective-capabilities` |
| 2 | [06 · Sous-agents : suivi et conversations](provider-agent-observation.md) | draft | `codex-interactive-session`, `grok-interactive-session` |
| 2 | [07 · Sous-agents : exécution, messages et arrêt réel](provider-agent-control.md) | draft | `provider-agent-observation` |
| 3 | [08 · Registre partagé et skills utilisables](capability-registry.md) | draft | `provider-effective-capabilities` |
| 3 | [09 · MCP natif et client François](provider-mcp-runtime.md) | draft | `capability-registry`, `codex-interactive-session`, `grok-interactive-session` |
| 3 | [10 · Workflows et orchestration portables](provider-workflow-runtime.md) | draft | `provider-agent-control`, `capability-registry` |
| 3 | [11 · Outils et questions dans la boucle François](provider-tool-parity.md) | draft | `provider-effective-capabilities`, `capability-registry` |
| 4 | [12 · Réglages, profils et commandes effectifs](provider-settings-parity.md) | draft | `provider-model-catalogs`, `codex-interactive-session`, `grok-interactive-session`, `capability-registry` |
| 4 | [13 · Compaction et continuité des sessions](provider-session-continuity.md) | draft | `codex-interactive-session`, `grok-interactive-session`, `provider-agent-control` |
| 4 | [14 · Contexte, consommation et quotas fiables](provider-usage-metrics.md) | draft | `provider-model-catalogs`, `codex-interactive-session`, `grok-interactive-session` |
| 4 | [15 · Pièces jointes et entrées multimodales](provider-input-parity.md) | draft | `provider-model-catalogs`, `codex-interactive-session`, `grok-interactive-session` |
| 4 | [16 · Remote et cloud : équivalents et limites prouvées](provider-remote-continuity.md) | draft | `provider-effective-capabilities` |

L'ordre est un ordre de priorité, pas une affirmation que les lots indépendants dépendent tous du précédent. Les dépendances ci-dessus constituent un graphe sans cycle. Le suivi d'avancement courant est le front-matter de chaque spec et sa carte Obsidian ; cette table date du découpage.

## 5. API contract

Aucun nouveau contrat monolithique. Chaque livraison gèle ses types, canaux et erreurs, et modifie en place les domaines existants. Frontend : `src` ; core : `src-tauri` et ses tests. Ne pas lancer d'implémenteur sur les drafts.

## 6. Data & state

Sources et capacités effectives par moteur/compte/modèle/version. Conserver les décisions Live et les responsabilités de `CONVENTIONS.md`. Le programme ne crée pas de registre, format ou état applicatif à lui seul.

## 7. Edge cases & errors

Chaque lot couvre sa continuité, isolation, annulation et dégradation. Captures authentifiées encore nécessaires pour contrôles d'enfants et transport Grok ; le CLI Grok est absent de l'environnement inspecté. Le probe anonyme Codex ne prouve pas les modèles autorisés sur le compte utilisateur.

## 8. Design brief

Pas de brief global : réutiliser les vues existantes. Chaque lot UI gelé possède son brief séparé. Le premier est `specs/design/codex-model-catalog.md`.

## 9. Acceptance criteria

- [ ] [01 · Catalogue Codex et efforts complets](codex-model-catalog.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [02 · Catalogues Claude, Grok et endpoints](provider-model-catalogs.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [03 · Capacités effectives par action](provider-effective-capabilities.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [04 · Sessions Codex interactives](codex-interactive-session.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [05 · Sessions Grok interactives](grok-interactive-session.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [06 · Sous-agents : suivi et conversations](provider-agent-observation.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [07 · Sous-agents : exécution, messages et arrêt réel](provider-agent-control.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [08 · Registre partagé et skills utilisables](capability-registry.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [09 · MCP natif et client François](provider-mcp-runtime.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [10 · Workflows et orchestration portables](provider-workflow-runtime.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [11 · Outils et questions dans la boucle François](provider-tool-parity.md) : livré, avec matrice par opération.
- [ ] [12 · Réglages, profils et commandes effectifs](provider-settings-parity.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [13 · Compaction et continuité des sessions](provider-session-continuity.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [14 · Contexte, consommation et quotas fiables](provider-usage-metrics.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [15 · Pièces jointes et entrées multimodales](provider-input-parity.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] [16 · Remote et cloud : équivalents et limites prouvées](provider-remote-continuity.md) : livré, ou conclusion de limite dûment prouvée pour le ticket d'investigation.
- [ ] Aucune capacité du brainstorm ne disparaît du périmètre par découpage.
- [x] Les seize tickets enfants existent dans Obsidian, avec dépendances et critères de fin ; chaque nouveau sous-découpage ajoute les tickets correspondants.
- [ ] Vérification finale de la matrice par runtime/compte/modèle/OS et de la continuité des surfaces communes.

## Remediation

(Vide ; aucune revue.)
