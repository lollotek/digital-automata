# development.md — Flusso di Sviluppo, Test e Automazione AI (v0.5)

## 1. Repository e struttura

Monorepo `pnpm` (frontend + pacchetti TS) con backend Python gestito da `uv` nella stessa repo.

```text
digital-automata/
├─ CLAUDE.md                  # istruzioni operative per l'AI
├─ docs/                      # spec, architettura, schema, roadmap, decisioni
├─ packages/
│  ├─ schema/                 # Zod → automa.schema.json, migrazioni di versione
│  ├─ core/                   # cinematica, ingranaggi, camme, collisioni (TS puro, zero DOM)
│  └─ fabrication/            # profili 2D, IR di fabbricazione, export SVG/DXF/STL
├─ apps/
│  └─ web/                    # PWA React + Three.js (viewport, timeline, editor, impostazioni)
├─ backend/                   # FastAPI + build123d (STEP), bridge file Blender
├─ blender/                   # addon Blender (import da automa.json)
├─ fixtures/                  # automa.json di esempio = test di regressione
└─ .claude/                   # settings, skill e agenti di progetto
```

## 2. Git e worktree

* `main` è sempre verde (test e typecheck passano). Nessun commit diretto di feature su `main`.
* Ogni feature vive in un **worktree** fratello della cartella principale:

```powershell
git worktree add ..\digital-automata-wt\feat-gears-spur -b feat/gears-spur
```

```powershell
git worktree remove ..\digital-automata-wt\feat-gears-spur
```

* Nomi branch: `feat/…`, `fix/…`, `docs/…`, `chore/…`. Commit in stile *Conventional Commits* (`feat(core): …`).
* Integrazione: push del branch su `origin` (`git@github.com:lollotek/digital-automata.git`) e **PR verso `main`**; merge solo con CI verde (D013).
* **Porte per worktree:** ogni worktree usa un file `.env.local` con `WEB_PORT` / `API_PORT` diversi, così più worktree possono girare in parallelo senza conflitti. Lo script `pnpm wt:new <nome>` crea worktree, installa dipendenze (store pnpm condiviso, `uv sync` veloce) e assegna porte libere.
* Hook locali con **lefthook**: `pre-commit` → format + lint dei file modificati; `pre-push` → typecheck + test unitari.

## 3. Strategia di test

| Livello | Strumento | Cosa verifica |
| --- | --- | --- |
| Unitari core | Vitest | formule (Grashof, angolo di trasmissione, interasse, evolvente, leggi di moto) su casi noti |
| Proprietà | Vitest + fast-check | invarianti: chiusura dei vincoli (errore < 1e-9 mm), continuità del moto, periodicità sul periodo macchina, simmetrie |
| Schema | Vitest + pytest | ogni file in `fixtures/` valida contro `automa.schema.json`; round-trip carica→salva identico; migrazioni da versioni precedenti |
| Golden | Vitest | profili generati (ingranaggi, camme) confrontati con snapshot numerici; export SVG/DXF confrontati testualmente |
| Backend | pytest | IR di fabbricazione → solido valido (volume > 0, chiuso, dimensioni attese), export STEP rileggibile |
| E2E e visivi | Playwright | flussi chiave della PWA e screenshot della viewport confrontati con baseline (stili linee nascoste, esploso, evidenziazione) |

**Definition of Done** di una feature: test del livello pertinente scritti, `pnpm check` verde (format, lint, typecheck, test), fixture aggiornate se lo schema cambia, documenti in `docs/` aggiornati se cambia un comportamento o una decisione.

## 4. Comandi standard (da creare in Milestone 0)

| Comando | Effetto |
| --- | --- |
| `pnpm dev` | PWA + backend in sviluppo |
| `pnpm check` | format, lint, typecheck, test unitari TS e Python |
| `pnpm test:e2e` | Playwright |
| `pnpm validate <file>` | valida un `automa.json` (schema + regole cinematiche) da CLI |
| `pnpm wt:new <nome>` / `pnpm wt:rm <nome>` | gestione worktree |

## 5. Automazione AI

Obiettivo: l'AI deve poter implementare, verificare e correggere una feature in autonomia, chiedendo solo per decisioni di prodotto.

* **`CLAUDE.md`**: mappa del progetto, comandi, convenzioni, regole (es. "la geometria 2D si calcola solo in `packages/core`", "ogni cambio di schema aggiorna fixture e migrazione").
* **`.claude/settings.json`** (condiviso): permessi preapprovati per `pnpm`, `uv`, `git` non distruttivo, `playwright`; hook che esegue il formatter dopo ogni modifica.
* **Skill di progetto** (`.claude/skills/`):
  * `new-mechanism` — scaffolding completo di un tipo di meccanismo: schema Zod, solutore, test di proprietà, rendering, fixture;
  * `validate-automa` — validazione e report leggibile di un progetto;
  * `visual-check` — avvia la PWA, cattura la viewport sui fixture e confronta con le baseline;
  * `feature-worktree` — crea il worktree, esegue la feature, lancia `pnpm check`, prepara il merge.
* **CLI headless**: ogni funzione del core è richiamabile da riga di comando (`pnpm validate`, export), così l'AI verifica i risultati senza interfaccia grafica.
* **Strumenti e connettori**:
  * browser integrato / Playwright per verifiche visive della PWA;
  * documentazione aggiornata delle librerie (es. connettore Context7) per Three.js, build123d, bpy;
  * **Blender MCP** (Milestone 8) per ispezionare e pilotare Blender dall'AI;
  * GitHub CLI (`gh`, da installare): apertura PR, lettura CI e commenti di review; GitHub Actions ripete `pnpm check` e i test E2E su ogni PR;
  * Forma MCP (opzionale, D014) per generare e ispezionare parti non meccaniche e produrre anteprime PNG senza browser.
