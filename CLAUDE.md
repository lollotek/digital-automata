# Digital Automata

Strumento personale (PWA TypeScript + Three.js, backend Python locale) per progettare, simulare cinematicamente e preparare alla fabbricazione automata meccanici a manovella.

## Stato

Fase di documentazione (v0.5). Il codice parte dalla Milestone 0 di `docs/roadmap.md`. Le sezioni "Comandi" e "Struttura" vanno completate in M0.

## Documenti (leggere prima di lavorare)

- `docs/decisions.md` — decisioni vincolanti (D001…). Non contraddirle: se serve cambiarne una, proponi una nuova decisione.
- `docs/spec.md` — requisiti funzionali.
- `docs/architecture.md` — stack, moduli, pipeline, Blender, gravità.
- `docs/schema_json.md` — formato `automa.json`, convenzioni, regole di validazione, valori attesi dell'esempio.
- `docs/roadmap.md` — milestone e criteri di completamento.
- `docs/development.md` — git/worktree, test, Definition of Done, automazione AI.
- `docs/futures_ideas.md` — cosa è escluso dall'MVP.

## Regole

- La geometria 2D (ingranaggi, camme, membri) si calcola **solo** in `packages/core` (D008).
- Il core è deterministico: posizione = funzione dell'angolo `θ`; niente motore fisico (D006).
- `automa.json` contiene solo dati di progetto; i valori derivati non si salvano.
- Ogni cambio di schema: aggiorna Zod, fixture, migrazione e `docs/schema_json.md`.
- Ogni feature in un git worktree dedicato; integra in `main` solo con `pnpm check` verde.
- Documenti e interfaccia in italiano; identificatori di codice e schema in inglese `snake_case` / `camelCase`.

## Comandi (da creare in M0)

- `pnpm dev`, `pnpm check`, `pnpm test:e2e`, `pnpm validate <file>`, `pnpm wt:new <nome>`, `pnpm wt:rm <nome>`
