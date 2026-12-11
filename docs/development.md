# development.md — Flusso di Sviluppo, Test e Automazione AI (v0.5)

## 1. Repository e struttura

Monorepo `pnpm` (frontend + pacchetti TS) con backend Python gestito da `uv` nella stessa repo.

```text
digital-automata/
├─ AGENTS.md / CLAUDE.md      # istruzioni operative per l'AI
├─ scripts/                   # check, dev, worktree, hook di formattazione
├─ .github/workflows/         # CI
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
pnpm wt:new gears-spur --type feat
```

```powershell
pnpm wt:rm gears-spur --type feat --delete-branch
```

`wt:new` esegue `git worktree add ..\digital-automata-wt\feat-gears-spur -b feat/gears-spur` (base `main`, modificabile con `--base`), scrive `.env.local` con porte libere e installa le dipendenze (`pnpm install --frozen-lockfile`, `uv sync --frozen`; `--skip-install` per saltare). `wt:rm` rimuove il worktree e, con `--delete-branch`, il branch se già integrato (`git branch -d`).

* Nomi branch: `feat/…`, `fix/…`, `docs/…`, `chore/…`. Commit in stile *Conventional Commits* (`feat(core): …`).
* Integrazione: push del branch su `origin` (`git@github.com:lollotek/digital-automata.git`) e **PR verso `main`**; merge solo con CI verde (D013) e, se lo esegue un agente, solo dopo l'ok esplicito dell'utente (D015). Merge di tipo *squash*.
* **Porte per worktree:** ogni worktree usa un file `.env.local` con `WEB_PORT` / `API_PORT` diversi, così più worktree possono girare in parallelo senza conflitti. Le porte avanzano a passi di 10 da 5173 (web) e 8765 (API); i test E2E usano `WEB_PORT + 1000`.
* Hook locali con **lefthook**: `pre-commit` → format + lint dei file modificati; `pre-push` → `pnpm check` completo.

## 3. Strategia di test

| Livello | Strumento | Cosa verifica |
| --- | --- | --- |
| Unitari core | Vitest | formule (Grashof, angolo di trasmissione, interasse, evolvente, leggi di moto) su casi noti |
| Proprietà | Vitest + fast-check | invarianti: chiusura dei vincoli (errore < 1e-9 mm), continuità del moto, periodicità sul periodo macchina, simmetrie |
| Schema | Vitest + pytest | ogni file in `fixtures/` valida contro `automa.schema.json`; round-trip carica→salva identico (identità **semantica**: il file riletto dà lo stesso documento, senza conservare spaziature né ordine delle chiavi); migrazioni da versioni precedenti |
| Golden | Vitest | profili generati (ingranaggi, camme) confrontati con snapshot numerici; export SVG/DXF confrontati testualmente |
| Backend | pytest | IR di fabbricazione → solido valido (volume > 0, chiuso, dimensioni attese), export STEP rileggibile |
| E2E e visivi | Playwright | flussi chiave della PWA (girano sulla build di produzione); screenshot della viewport confrontati con baseline (stili linee nascoste, esploso, evidenziazione) **da M3**, quando esiste la viewport 3D |

**Typecheck:** `pnpm check` controlla il `tsconfig.json` di ogni pacchetto e, se c'è, il suo `tsconfig.node.json`. In `packages/core` i moduli di libreria non vedono i tipi di Node (girano anche nella PWA); CLI e test stanno nel `tsconfig.node.json`.

**Definition of Done** di una feature: test del livello pertinente scritti, `pnpm check` verde (format, lint, typecheck, test), fixture aggiornate se lo schema cambia, documenti in `docs/` aggiornati se cambia un comportamento o una decisione.

## 4. Comandi standard

**Prerequisiti:** Node.js 24 (`.nvmrc`), `corepack enable` (attiva la versione di pnpm fissata in `package.json` → `packageManager`; se l'abilitazione non è possibile, `corepack pnpm …` funziona ovunque), `uv` (installa da solo Python 3.12), `gh`. Prima installazione: `pnpm install` (installa anche gli hook lefthook) e `uv --directory backend sync`; per gli E2E `pnpm --filter @da/web exec playwright install chromium`.

| Comando | Effetto |
| --- | --- |
| `pnpm dev` | PWA (Vite) + backend (uvicorn `--reload`) sulle porte di `.env.local` |
| `pnpm check` | Biome (format + lint), typecheck dei pacchetti, Vitest, Ruff, pytest |
| `pnpm check:ts` / `pnpm check:py` | solo la parte TypeScript / Python |
| `pnpm test:e2e` | Playwright sulla build di produzione |
| `pnpm validate <file…> [--json]` | valida un `automa.json` con il core: migrazione, schema, regole strutturali e cinematiche, valori derivati (rapporti, periodo macchina); exit 0 / 1 / 2 (gli avvisi non cambiano l'exit code) |
| `pnpm export-blender <file> [-o out.zip \| --payload out.json]` | genera il manifest/payload Blender o scarica il pacchetto `.zip` dal backend locale (M8) |
| `pnpm verify:blender` | esegue lo scenario completo M8 su Blender reale leggendo `BLENDER_PATH` da `.env.local` (vedi `.env.example`) |
| `pnpm schema:gen` | rigenera i JSON Schema in `packages/schema/generated/` (un test segnala se non sono aggiornati) |
| `pnpm format` | formatta con Biome |
| `pnpm wt:new <nome>` / `pnpm wt:rm <nome>` / `pnpm wt:list` | gestione worktree |

Le regole cinematiche di `schema_json.md` §5 arrivano col core a partire da M1 (grafo, ingranaggi, meccanismi planari e moti in M1); quelle non ancora implementate (camme, gravità, collisioni…) `pnpm validate` le elenca come "non ancora verificate".

## 5. Automazione AI

Obiettivo: l'AI deve poter implementare, verificare e correggere una feature in autonomia, chiedendo solo per decisioni di prodotto.

* **`AGENTS.md`** (per tutti gli agenti) e **`CLAUDE.md`** (lo importa e aggiunge note per Claude Code): mappa del progetto, comandi, convenzioni, regole (es. "la geometria 2D si calcola solo in `packages/core`", "ogni cambio di schema aggiorna fixture e migrazione").
* **`.claude/settings.json`** (condiviso): permessi preapprovati per `pnpm`, `uv`, `git` non distruttivo; `git push`, `gh pr merge` e i comandi distruttivi chiedono conferma; hook (`scripts/format-hook.mjs`) che formatta con Biome o Ruff dopo ogni modifica.
* **Skill di progetto** (`.claude/skills/`):
  * `new-mechanism` — scaffolding completo di un tipo di meccanismo: schema Zod, solutore, test di proprietà, rendering, fixture;
  * `validate-automa` — validazione e report leggibile di un progetto;
  * `visual-check` — E2E, avvio della PWA e screenshot da controllare (baseline automatiche da M3);
  * `feature-worktree` — crea il worktree, esegue la feature, lancia `pnpm check`, apre la PR e attende l'ok dell'utente per il merge (D015).
* **CLI headless**: ogni funzione del core è richiamabile da riga di comando (`pnpm validate`, export), così l'AI verifica i risultati senza interfaccia grafica.
* **Strumenti e connettori**:
  * browser integrato / Playwright per verifiche visive della PWA;
  * documentazione aggiornata delle librerie (es. connettore Context7) per Three.js, build123d, bpy;
  * **Blender MCP** (Milestone 8) per ispezionare e pilotare Blender dall'AI;
  * GitHub CLI (`gh`): apertura PR, lettura CI e commenti di review; GitHub Actions ripete `pnpm check` e i test E2E su ogni PR;
  * Forma MCP (opzionale, D014) per generare e ispezionare parti non meccaniche e produrre anteprime PNG senza browser.
