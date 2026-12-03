# AGENTS.md — Istruzioni Operative per Agenti AI

## Panoramica

**Digital Automata** è uno strumento personale (PWA TypeScript + Three.js, backend Python locale con FastAPI + `build123d`, addon Blender) per progettare, simulare cinematicamente e preparare alla fabbricazione automata meccanici a manovella o a piccolo motore.

## Stato del progetto

Fase di documentazione (**v0.5**). Il codice parte dalla **Milestone 0** di `docs/roadmap.md`. Le sezioni **Struttura** e **Comandi** vanno aggiornate e verificate in M0 man mano che gli script vengono creati.

## Documenti da leggere prima di lavorare

Consulta sempre la documentazione in `docs/` prima di proporre o implementare modifiche:

- `docs/decisions.md` — decisioni architetturali vincolanti (`D001`–`D014`). **Non contraddirle**: se serve cambiarne una, proponi una nuova decisione che superi la precedente.
- `docs/spec.md` — requisiti funzionali, catalogo meccanismi, moti desiderati, gravità, esportazioni e casi d'uso.
- `docs/architecture.md` — stack tecnologico, moduli del monorepo, pipeline di export, viewport line-art, integrazione Blender.
- `docs/schema_json.md` — formato `automa.json`, convenzioni geometriche, regole di validazione e valori attesi dell'esempio (test di regressione).
- `docs/roadmap.md` — piano a milestone (M0–M8) e criteri di completamento.
- `docs/development.md` — flusso git/worktree, strategia di test, Definition of Done e automazione AI.
- `docs/futures_ideas.md` — funzionalità esplicitamente escluse dall'MVP (da non introdurre fuori scope).

## Regole vincolanti

1. **Unica fonte della geometria 2D (D008):** i profili 2D di ingranaggi, camme e membri si calcolano **solo** in `packages/core` (TypeScript puro, zero dipendenze da DOM/React). `packages/fabrication` e `backend/` consumano l'IR generato dal core.
2. **Core deterministico, niente motore fisico (D006):** ogni posizione è funzione pura dell'angolo `θ` dell'albero principale. La gravità entra solo tramite verifiche analitiche quasi-statiche.
3. **Nessun dato derivato in `automa.json`:** salva solo dati di progetto. Rapporti, interassi calcolati, periodo macchina, stato di collisione e report si ricalcolano sempre a runtime.
4. **Coerenza dello schema:** ogni modifica allo schema di `automa.json` deve aggiornare insieme:
   - definizione Zod e `automa.schema.json` in `packages/schema`,
   - fixture in `fixtures/`,
   - script di migrazione `vN → vN+1` e relativo test,
   - documentazione in `docs/schema_json.md`.
5. **Flusso Git e Worktree (D011, D013):**
   - `main` deve restare sempre verde; nessun commit diretto di feature su `main`.
   - Ogni feature vive in un git worktree dedicato (`..\digital-automata-wt\<nome>`, branch `feat/...`, `fix/...`, `docs/...`, `chore/...`).
   - Commit in formato *Conventional Commits* (es. `feat(core): aggiungi solutore scotch_yoke`).
   - Integrazione in `main` tramite PR su `origin` (`git@github.com:lollotek/digital-automata.git`) solo con `pnpm check` e CI verdi.
6. **Lingua e naming:**
   - Documentazione, messaggi di commit descrittivi e interfaccia utente in **italiano**.
   - Identificatori di codice, tipi, chiavi JSON ed enum in **inglese** (`camelCase` in TS, `snake_case` in schema JSON e Python).
7. **Rigenerabile vs manuale:** non sovrascrivere mai parti marcate `locked_manual_edits: true` o sezionate in Blender; segnalare sempre tramite report d'impatto.

## Struttura del repository (target M0)

```text
digital-automata/
├─ AGENTS.md / CLAUDE.md   # istruzioni operative per agenti AI
├─ docs/                   # documentazione di progetto (v0.5)
├─ packages/
│  ├─ schema/              # Zod → automa.schema.json, migrazioni, CLI validate
│  ├─ core/                # grafo cinematico, meccanismi, ingranaggi, camme, gravità, collisioni, sintesi
│  └─ fabrication/         # profili 2D, tolleranze, provini, IR di fabbricazione, SVG/DXF/STL
├─ apps/
│  └─ web/                 # PWA React 19 + Three.js (R3F) + Zustand + Tailwind/shadcn
├─ backend/                # Python 3.12 (uv) + FastAPI + build123d (STEP)
├─ blender/                # Addon bpy (import unidirezionale + manifest)
└─ fixtures/               # automa.json di riferimento per test di regressione
```

## Comandi standard (da implementare in M0)

- `pnpm dev` — avvia PWA e backend locale in sviluppo (porte isolate per worktree via `.env.local`).
- `pnpm check` — esegue format/lint (Biome + Ruff), typecheck e test unitari/proprietà/schema (Vitest + pytest).
- `pnpm test:e2e` — esegue i test E2E e di regressione visiva con Playwright.
- `pnpm validate <file>` — valida un `automa.json` (schema + regole cinematiche) da CLI headless.
- `pnpm wt:new <nome>` / `pnpm wt:rm <nome>` — crea o rimuove un worktree con porte dedicate.

## Definition of Done

Una feature è completa solo quando:
- sono stati scritti i test del livello pertinente (unitari, proprietà `fast-check`, golden, schema, backend `pytest` o E2E Playwright);
- `pnpm check` passa senza errori né warning;
- eventuali fixture e migrazioni sono aggiornate;
- i file in `docs/` riflettono eventuali cambi di comportamento o nuove decisioni (`docs/decisions.md`).

## Ambiente locale (Windows / PowerShell)

- Sistema operativo: Windows con PowerShell.
- Toolchain: Node.js + `pnpm` (gestione workspace TS), Python 3.12 + `uv` (gestione `backend/`), `gh` (GitHub CLI per PR e CI).
- Per verifiche visive della PWA usare Playwright o browser subagent; dalla M8 usare **Blender MCP** per ispezionare la scena Blender.
