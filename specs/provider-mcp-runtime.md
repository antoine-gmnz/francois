---
id: provider-mcp-runtime
title: "09 · MCP natif et client François"
status: draft
branch: feat/provider-mcp-runtime
created: 2026-09-17
depends_on: [multi-provider-seam, codex-process-adapter, grok-interactive-session]
reviewed_base:
reviewed_digest:
design_files: []
---

# 09 · MCP natif et client François

> **Décision MP-7 (FRAN-9), 2026-12-16 — garder, réduit : méthode par défaut + surcharge par runtime ; la partie « client MCP de la boucle François » est abandonnée.** Défauts du trait : `resource` → `None` (l'inventaire au format Claude répond) et `native_mcp_trust` → `None` ; Codex surcharge les deux. Reste la surcharge des runtimes ACP. Le client MCP dans la boucle Rust de François est abandonné : `legacy-runtime-scope` exclut tout nouveau harnais maison, et ajouter un provider doit rester l'écriture d'un descripteur, pas l'agrandissement de la boucle.
> Hors périmètre de l'epic FRAN-1 : la décision est prise, rien n'est implémenté ici.

> Draft de découpage — non dispatchable. Les critères ci-dessous fixent la cible, pas un contrat gelé.
> Programme : [provider-capability-parity](provider-capability-parity.md), phase 3.
> Ordre choisi sur délégation utilisateur du 2026-09-17 ; un ticket Obsidian porte exactement cet identifiant.

## 1. Summary

Rendre la gestion et l'usage MCP effectifs sur les CLIs et dans la boucle François.

## 2. Goals & non-goals

- Relier discovery/connexion/outils natifs aux panneaux communs.
- Ajouter le client MCP nécessaire à la boucle Rust.
- Définir auth, consentement, activation, déconnexion et reconnexion par compte/projet.

La cible globale reste celle du programme ; les capacités des lots voisins n'en sont pas exclues. Aucun nouveau provider ni parité de qualité des modèles. Découper encore avant gel si le contrat dépasse environ 300 lignes, en créant les tickets correspondants.

## 3. User stories / flows

À détailler au gel dans les vues existantes, souris et clavier inclus. L'action affichée doit produire un effet vérifié dans le bon moteur, compte et modèle.

## 4. Functional requirements

Les exigences FR numérotées seront dérivées des preuves et des critères §9. Aucun payload ou contrôle natif ne doit être inventé pour combler une preuve manquante.

## 5. API contract

Contrats existants à étendre en place : `contract/mcp-panel.ts`, `contract/permission-guardrails.ts`, `contract/common.ts`, `contract/multi-provider-openai.ts`. Types, canaux, validation et erreurs exacts restent à figer après les points ci-dessous. Pas de deuxième contrat propriétaire d'un domaine existant.

- [ ] Figer transports et auth supportés, provenance des secrets et scope d'activation.
- [ ] Vérifier mapping natif et budget/cycle de vie du client Rust.

## 6. Data & state

Définir sources d'autorité, fraîcheur, propriété, invalidation et persistance au gel. Garder compte/moteur/protocole distincts et les fils natifs séparés des transcripts rendus. Les implémenteurs ne doivent pas déduire ces décisions de ce draft.

## 7. Edge cases & errors

Documenter au gel les cas absents/partiels, erreurs natives, déconnexion, changement de compte et reprise. Une capacité non vérifiée reste à investiguer, jamais « impossible » par défaut.

## 8. Design brief

Vues existantes, mêmes interactions pour les capacités communes ; limitations au point d'usage. Le brief complet sera écrit dans `specs/design/provider-mcp-runtime.md` au gel si le lot modifie l'UI.

## 9. Acceptance criteria

- [ ] Un serveur déclaré n'est pas montré comme connecté sans preuve.
- [ ] Un outil MCP peut être appelé et restitué avec autorisation et résultat.
- [ ] Erreur, annulation et auth requise ont des états précis ; aucune fuite intercompte.
- [ ] Les payloads/contrôles nécessaires sont étayés par code, documentation officielle et captures réelles lorsque requis.
- [ ] Les régressions sur shell, git/diff, worktrees, layout, notifications et continuité liées aux événements modifiés sont couvertes.
- [ ] §5 complet, brief applicable et tests d'acceptation définis avant passage à frozen/Ready to build.

## Remediation

(Vide ; aucune revue.)
