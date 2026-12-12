# AGENTS.md — Istruzioni Operative per Agenti AI

## Panoramica

**Digital Automata** è uno strumento personale (PWA TypeScript + Three.js, backend Python locale con FastAPI + `build123d`, addon Blender) per progettare, simulare cinematicamente e preparare alla fabbricazione automata meccanici a manovella o a piccolo motore.

## Stato del progetto

Documentazione **v0.5** e schema `automa.json` **v0.8.0** (con migrazioni `0.5.0 → 0.6.0 → 0.7.0 → 0.8.0`). **Milestone 0** (fondamenta) implementata: monorepo, schema Zod e validazione, shell PWA con Impostazioni, backend `/api/health`, script worktree, CI. **Milestone 1** (core cinematico e timeline) implementata: `packages/core` con grafo cinematico, rapporti, versi e periodo macchina, ingranaggi `spur_pair` (evolvente, spostamento di profilo, profilo del dente, proposte `from_center_distance`) e `bevel_pair_90`, meccanismi planari (4-bar, biella-manovella, glifi, eccentrico) con verifiche di chiusura e angolo di trasmissione, confronto con i moti desiderati e valutazione a un angolo `θ`; `pnpm validate` passa dal core. PWA: editor dei parametri generato dallo schema (albero del progetto, diagnostica, valori calcolati, proposta della quota delle coniche), apri/salva con File System Access API, undo/redo, timeline sul periodo macchina (scrub, riproduzione, passo-passo, marcatori dei problemi, moto voluto e ottenuto) e vista 2D SVG per piano (meccanismi planari, traiettoria del punto di biella, ruote cilindriche con profilo a evolvente). **Milestone 2** (camme, onde, cremagliera e gravità) implementata: `packages/core` completa il catalogo MVP con `radial_cam` (6 combinazioni cedente, 6 leggi, profilo 2D, angolo di pressione e curvatura), `multi_phase_wave`, `rack_pinion` (geometria ISO 53, profilo 2D con fase allineata, cinematica e moti) e verifiche analitiche di gravità / parti non vincolate; vista 2D SVG, pannello valori calcolati e fixture M2 aggiornati nella PWA. **Milestone 3** (viewport 3D, Impostazioni e Web Worker) implementata: API unica di posa 3D `resolveAttachFrame` / `partWorldFrame` (D017, passo livelli `5 mm`), calcolo del ciclo in Web Worker, scene graph 3D puro (`scene3d.ts`), viewport 3D ortografica Three.js/R3F line-art (tutti e 4 gli stili di spigoli nascosti D010, Home isometrica, esploso, zone, selezione e allarmi) affiancata ai Piani 2D con toggle rapidi, i 4 fixture benchmark (`benchmark_koi_wave`, `benchmark_dino_walk`, `benchmark_hand_crank_bird`, `benchmark_woodpecker`) e la suite E2E Playwright (`viewport3d.spec.ts`). **Milestone 4** (volumi, aperture e collisioni) implementata: motore analitico 3D puro in `packages/core/src/collisions/` (`safe_zone`, `forbidden_zones`, `exit_ports` come corridoi, inviluppi semplificati via `partWorldFrame`, campionamento adattivo su `base_step_deg`), report esportabile `automa.report.json` (CLI `--report` e PWA), importazione e scalatura mesh di riferimento STL/OBJ nella PWA, 5 fixture negativi in `fixtures/invalid/` e tutti i fixture di riferimento (esempio + 4 benchmark) validi. **Milestone 5a** (calibrazione, raccordi ed export offline dalla PWA) implementata (verifica fisica da fare): verifica cerchio di piede vs albero (`gear_root_hits_shaft` / `gear_root_margin_thin`) e doppio contorno a canale per camme `return: "positive"` (`camPositiveTrack2D` + `cam_positive_requires_roller`) in `packages/core`; nuovo pacchetto `packages/fabrication` (`@da/fabrication`) con IR di fabbricazione (`ir_version: 1`: ingranaggi, parametri conici per M7, link planari/onde, camme, alberi stampati con `d_flat` parziale e `circlip`, pannelli a incastro complementare con `exit_ports` orientati, dime di foratura 2D, provini `embossed` con cifre vettoriali leggibili e `notches` mappabili su `global` o `overrides`), export SVG 1:1, DXF 1:1 (`@tarikjabiri/dxf`) e STL binario watertight (`manifold-3d` WASM); pannello **Esporta** e azioni calibrazione con undo atomico nella PWA. **Milestone 5b** (spike Forma / `sculta-3d`, **D014 accettata**) completata: adapter opzionale `@da/fabrication/forma` sullo stesso IR e benchmark comparativo vs `manifold-3d` (`forma-spike.test.ts`: 100% watertight, scostamento profilo ≤ `0,0001 mm`, export `.3mf` `millimeter`, guscio `bevel`+`shell`, PNG/SVG zero-GPU; `manifold-3d` resta primario per lo STL). **Milestone 6** (sintesi semplificata "motion-first") completata: `packages/core/src/synthesis/` (catalogo candidati ordinati per semplicità, dimensionamento in forma chiusa di ingranaggi/eccentrico/glifo di Scott/biella-manovella/glifo oscillante/4-bar simmetrico e a ritorno rapido, generazione diretta di `radial_cam` dalla curva con dimensionamento automatico del raggio base, ottimizzazione numerica deterministica del 4-bar per traiettorie `path`, `applySynthesisCandidate` puro), CLI `pnpm synthesize`, dialog **Sintesi** nella PWA con editor traiettoria 2D (`PathSketcher`), anteprima curve SVG e inserimento con undo atomico, fixture `synthesized_walking_path.automa.json`, test unitari/`fast-check` ed E2E (`synthesis.spec.ts`). **Milestone 7** (backend locale FastAPI + `build123d` → STEP) implementata (verifica manuale in CAD esterno da fare): `packages/fabrication` aggiunge operazione `boss` (mozzi sulle ruote cilindriche e flangia boccole), categoria `bushing` e `d_flat_depth_mm` sui conici; `backend/` implementa il motore B-Rep `build123d` per tutte le categorie IR inclusi i solidi 3D dentati dei conici a 90° con gioco circolare effettivo, costruiti dal contorno dei denti al tallone calcolato nel core (`bevelHeelProfile3D` → `bevel_params.heel_profile_mm`, IR `ir_version: 2`, D008), ed espone `/api/export/step`, `/api/export/step-bundle` (ZIP + `manifest.json`) e `/api/export/stl`; PWA collegata via `backend/client.ts`, `BackendStatus` con refresh ed `ExportDialog` con STEP singolo, pacchetto `.zip`, STL conici e fallback offline; test `pytest` (`test_cad_step.py`) ed E2E (`backend-step.spec.ts`). **Milestone 8** (**Bridge Blender unidirezionale**) implementata: `packages/fabrication/src/blender.ts` (`buildBlenderManifest`, pose 3D D017 a `θ = 0`, `params_hash`, driver `shaft_rotation`, controlli bloccati D009, collisioni) + CLI `pnpm export-blender`; backend `POST /api/export/blender-bundle` (unico generatore `.zip` con `automa.json`, `manifest.json`, `meshes/*.stl` via `build123d` inclusi conici 3D); PWA (`ExportDialog` con **Pacchetto Blender (.zip)**); addon Blender 4.2+/5.x `blender/digital_automata_bridge/` (logica pura `core/` testata da `pytest` + strato `bpy` `ops/` in unità 1:1 mm, protezione per `locked_manual_edits`, split esplicito via `automa_split_parent` e scultura, report d'impatto JSON/Markdown); fixture `fixtures/pedestal_head_and_leg_reimport.automa.json`, verifica su Blender 5.1.1 reale (`pnpm verify:blender` via `BLENDER_PATH` in `.env.local` + ispezione visiva via Blender MCP) ed E2E (`blender-export.spec.ts`). Tutte le milestone MVP (M0–M8) e **Milestone 9** (**Round-trip bidirezionale Blender, animazione completa e unificazione `pose3d`**, D009/D017/D018) sono implementate: schema `0.7.0` (`parts[].blender.role`), pose 3D unificate in `packages/core/src/pose3d.ts` condivise tra `scene3d.ts` e `blender.ts`, manifest Blender v2 con animazione campionata (`sampled_frames` → `Action` nativi Blender), motore patch RFC 6902 (`packages/core/src/patch.ts`, CLI `pnpm apply-patch`), addon Blender bidirezionale (`core/patch.py`, `ops/exporter.py`), dialogo PWA `PatchReviewDialog` e gestione errori OpenCascade leggibile nel backend. **Milestone 10** (**Composizione cinematica DAG**, D019) implementata: schema `0.8.0` con alberi oscillanti `shafts[].driven_by` (grafo DAG con ordinamento topologico e codice `kinematic_cycle`, cremagliere alternate), gerarchia mobile `mechanisms[].parent_attach` / `parent_offset` a semantica assoluta (ingresso del figlio `φ = s·α − β` compensato dalla rotazione del padre, `parent_attach_axis_mismatch` e avviso `parent_attach_off_shaft`), alberi a gomiti `shafts[].crank_throws` (collisioni, viewport, IR `ir_version: 3` con `crank_params`, STL `manifold-3d` e STEP `build123d`), posa campionata in Blender per organi su alberi oscillanti e meccanismi figli, fixture `oscillating_rack_and_chain`, `articulated_koi_spine`, `crankshaft_wire_walker` e negativi `kinematic_cycle`, `crank_throw_overlap`; in M5/M7 restano le verifiche fisiche/CAD esterne.

## Documenti da leggere prima di lavorare

Consulta sempre la documentazione in `docs/` prima di proporre o implementare modifiche:

- `docs/decisions.md` — decisioni architetturali vincolanti (`D001`–`D019`). **Non contraddirle**: se serve cambiarne una, proponi una nuova decisione che superi la precedente.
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
   - Ogni feature vive in un git worktree dedicato creato con `pnpm wt:new` (`..\digital-automata-wt\<type>-<nome>`, branch `feat/...`, `fix/...`, `docs/...`, `chore/...`).
   - Commit in formato *Conventional Commits* (es. `feat(core): aggiungi solutore scotch_yoke`).
   - Integrazione in `main` tramite PR su `origin` (`git@github.com:lollotek/digital-automata.git`) solo con `pnpm check` e CI verdi.
   - **Merge (D015):** un agente può fare il merge di una PR solo dopo un ok esplicito dell'utente per quella PR.
6. **Lingua e naming:**
   - Documentazione, messaggi di commit descrittivi e interfaccia utente in **italiano**.
   - Identificatori di codice, tipi, chiavi JSON ed enum in **inglese** (`camelCase` in TS, `snake_case` in schema JSON e Python).
7. **Rigenerabile vs manuale:** non sovrascrivere mai parti marcate `locked_manual_edits: true` o sezionate in Blender; segnalare sempre tramite report d'impatto.

## Struttura del repository

```text
digital-automata/
├─ AGENTS.md / CLAUDE.md   # istruzioni operative per agenti AI
├─ .claude/                # impostazioni Claude Code, hook di formattazione, skill di progetto
├─ .github/workflows/      # CI (pnpm check, validate, E2E)
├─ docs/                   # documentazione di progetto (v0.5)
├─ scripts/                # check.mjs, dev.mjs, worktree.mjs, format-hook.mjs
├─ packages/
│  ├─ schema/              # Zod → generated/*.schema.json, regole strutturali, migrazioni, Settings
│  ├─ core/                # grafo, ingranaggi, meccanismi planari, moti, CLI validate (M1); camme, onde, cremagliera, gravità (M2); collisioni (M4)
│  └─ fabrication/         # (M5) profili 2D, tolleranze, provini, IR, SVG/DXF/STL
├─ apps/
│  └─ web/                 # PWA React 19 + Vite + Tailwind/shadcn + Zustand (Three.js/R3F da M3); e2e/ Playwright
├─ backend/                # Python 3.12 (uv) + FastAPI (build123d da M5); tests/ pytest
├─ blender/                # (M8) addon bpy
└─ fixtures/               # automa.json di riferimento per test di regressione
```

## Comandi

| Comando | Cosa fa |
|---|---|
| `pnpm dev` | PWA (Vite) + backend (uvicorn `--reload`) sulle porte di `.env.local` |
| `pnpm check` | Biome, typecheck, Vitest, Ruff, pytest (`pnpm check:ts` / `pnpm check:py` per una metà) |
| `pnpm test:e2e` | Playwright sulla build di produzione (porta `WEB_PORT + 1000`) |
| `pnpm validate <file…> [--json]` | valida `automa.json` col core (migrazione, schema, regole strutturali e cinematiche, valori derivati) |
| `pnpm apply-patch <automa.json> <patch.json> [--out …]` | valida e applica una proposta `automa.patch.json` (RFC 6902, D009/D018) |
| `pnpm synthesize <file…> [--motion <id>] [--json]` | propone e dimensiona candidati di sintesi per i `motions` del progetto (M6) |
| `pnpm export-blender <file> [-o out.zip \| --payload out.json]` | genera il manifest Blender o scarica il pacchetto `.zip` dal backend locale (M8) |
| `pnpm verify:blender` | verifica end-to-end M8 su Blender reale (legge `BLENDER_PATH` da `.env.local`) |
| `pnpm schema:gen` | rigenera `packages/schema/generated/*.schema.json` |
| `pnpm format` | formatta con Biome |
| `pnpm wt:new <nome> [--type feat\|fix\|docs\|chore]` | crea worktree + branch, porte dedicate, installa le dipendenze |
| `pnpm wt:rm <nome> [--type …] [--delete-branch]` / `pnpm wt:list` | rimuove / elenca i worktree |

Backend da solo: `uv --directory backend run pytest`, `uv --directory backend run ruff check`.

## Definition of Done

Una feature è completa solo quando:
- sono stati scritti i test del livello pertinente (unitari, proprietà `fast-check`, golden, schema, backend `pytest` o E2E Playwright);
- `pnpm check` passa senza errori né warning;
- eventuali fixture e migrazioni sono aggiornate;
- i file in `docs/` riflettono eventuali cambi di comportamento o nuove decisioni (`docs/decisions.md`).

## Ambiente locale (Linux / Windows)

- Sviluppo cross-platform su Linux e Windows (CI su `ubuntu-latest`). Gli script in `scripts/` gestiscono entrambi i sistemi operativi.
- Toolchain: Node.js 24+ (`.nvmrc`) + `pnpm` (versione fissata in `package.json` → `packageManager`; se `pnpm` non è nel PATH usa `corepack pnpm …` su Node 24 o direttamente `node scripts/check.mjs`), Python 3.12 + `uv` (gestione `backend/`), `gh` (GitHub CLI per PR e CI).
- Hook git (lefthook, installati da `pnpm install`): pre-commit formatta i file in stage, pre-push esegue `pnpm check`.
- Per verifiche visive della PWA usare Playwright o browser subagent; dalla M8 usare **Blender MCP** per ispezionare la scena Blender.
