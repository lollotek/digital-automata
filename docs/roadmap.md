# roadmap.md — Piano di Sviluppo a Milestone (v0.5)

> Novità v0.5: Milestone 0 di fondamenta (git, worktree, test, automazione AI); vecchia M1 divisa in tre parti; sintesi semplificata come milestone dedicata; STL anticipato nella PWA; backend locale per STEP; Blender in coda.

## 1. Strategia

* Ogni milestone produce un risultato **utilizzabile e verificabile** da solo, con test automatici e almeno un fixture `automa.json` nuovo.
* Il **core** (TS puro) precede sempre l'interfaccia: ogni funzione è verificabile da CLI prima di avere una UI.
* Ogni feature si sviluppa in un **worktree** dedicato e si integra in `main` solo con `pnpm check` verde (`development.md`).
* La fabbricazione (M5) precede la sintesi (M6): prima si stampa e si verifica fisicamente, poi si automatizza la scelta dei meccanismi.

```mermaid
flowchart LR
    M0["M0 Fondamenta"] --> M1["M1 Core cinematico"]
    M1 --> M2["M2 Camme, onde, gravità"]
    M2 --> M3["M3 Viewport 3D e Impostazioni"]
    M3 --> M4["M4 Volumi e collisioni"]
    M4 --> M5["M5 Calibrazione ed export PWA"]
    M5 --> M6["M6 Sintesi semplificata"]
    M5 --> M7["M7 Backend STEP"]
    M7 --> M8["M8 Bridge Blender"]
    M8 --> M9["M9 Round-trip Blender e pose3d"]
    M9 --> M10["M10 Composizione cinematica DAG"]
```

---

## 2. Milestone

### M0 — Fondamenta del repository e automazione AI

* **Deliverable:**
  * monorepo pnpm + `uv`, struttura cartelle di `development.md` §1, TypeScript strict, Biome, Vitest, Playwright, lefthook;
  * `packages/schema` con lo schema v0.5 in Zod, generazione di `automa.schema.json`, validatore CLI `pnpm validate`, framework di migrazione (nessuna migrazione `0.4 → 0.5`, D016);
  * `fixtures/` con l'esempio di `schema_json.md` §4 come primo test;
  * guscio della PWA (Vite + React + `vite-plugin-pwa`) installabile, con pannello Impostazioni vuoto ma persistente;
  * GitHub Actions su ogni PR (`pnpm check` + E2E), protezione di `main`;
  * `CLAUDE.md` completo, `.claude/settings.json`, skill di progetto (`new-mechanism`, `validate-automa`, `visual-check`, `feature-worktree`), script `wt:new` / `wt:rm`.
* **Fatto quando:** un nuovo worktree si crea con un comando, `pnpm check` è verde, il fixture valida e l'AI esegue una feature di prova (es. un campo nuovo nello schema) dal worktree alla PR con CI verde senza intervento; il merge avviene dopo l'ok esplicito dell'utente (D015).
* **Stato:** completata.

### M1 — Core cinematico, ingranaggi e timeline

* **Deliverable:**
  * grafo cinematico: drive → alberi → trasmissioni → meccanismi → parti; rapporti, versi, **periodo macchina**;
  * solutori: `crank_direct`, `eccentric`, `scotch_yoke`, `slider_crank`, `slotted_lever`, `four_bar` (Grashof, ramo, punto di biella, angolo di trasmissione, chiusura);
  * ingranaggi `spur_pair` (evolvente, spostamento di profilo, sottotaglio, ricoprimento, modalità `from_teeth` e `from_center_distance`), `bevel_pair_90` (solo cinematica e ingombro);
  * `motions` in modalità analisi: moto voluto sovrapposto al moto ottenuto, scarto massimo;
  * UI: editor dei parametri, timeline con scrub e riproduzione, **vista 2D per piano** (SVG) di ogni meccanismo, salva/apri con File System Access API, undo/redo.
* **Fatto quando:** l'esempio v0.5 (senza camma) si apre, si anima sul periodo di 720°, mostra Grashof e angolo di trasmissione e si salva identico; i test di proprietà sulla chiusura passano.
* **Stato:** completata. Il criterio è coperto dall'E2E `apps/web/e2e/timeline.spec.ts` e dai test di proprietà di `packages/core`. In M1 il ciclo girava nel thread principale; il Web Worker è stato introdotto in M3.

### M2 — Camme, onde multi-fase, cremagliera e gravità

* **Deliverable:**
  * `radial_cam` con cedente traslante e oscillante, contatto a coltello, rullo e piatto; leggi `dwell`, `cycloidal`, `harmonic`, `polynomial_345`, `drop`, `snap`; angolo di pressione, raggio di curvatura;
  * `multi_phase_wave` come composizione di stadi;
  * `rack_pinion`;
  * gravità: distacco del cedente con rpm massimo, ritorno impossibile, parti non vincolate.
* **Fatto quando:** l'esempio v0.5 completo produce i valori della tabella `schema_json.md` §4.1 nei test.
* **Stato:** completata (schema `0.6.0` con migrazione `0.5.0 → 0.6.0`, fixture `woodpecker_cam_wave_rack.automa.json`, test di regressione su §4.1, property test `fast-check` e viste 2D SVG). Restano tracciati come follow-up il doppio contorno per camme `return: "positive"` (in M5) e gli alberi oscillanti / catene cinematiche (post-MVP in `futures_ideas.md`).

### M3 — Viewport 3D e Impostazioni

* **Deliverable:**
  * API unica di posa 3D nel core per ogni `attach` a `θ` (**D017**), usata da viewport 3D e consumatori successivi (M4, M5, M8);
  * viewport Three.js ortografica, orbita/pan/zoom, **Home** isometrica, line art con spigoli nascosti (`hidden` / `dashed_translucent` / `dashed` / `visible`), esploso a slider, evidenziazione selezione e allarmi, livelli (`layer`) lungo gli alberi;
  * pannello **Impostazioni** completo (viewport, simulazione, generali), esporta/importa `settings.json`;
  * calcolo del ciclo in Web Worker;
  * fixture semplificati dei benchmark costruibili nell'MVP (`spec.md` §4.1: Koi, dinosauro a 4-bar, uccello a manovella approssimato, picchio con camma `snap`) per verifiche visive e di regressione.
* **Fatto quando:** le baseline Playwright dei fixture (inclusi i benchmark) coincidono per ogni stile di linee nascoste e il ciclo gira fluido (≥ 50 fps su browser con accelerazione hardware; in CI headless senza GPU/SwiftShader il test verifica il rendering WebGL continuo senza blocchi).
* **Stato:** completata — API posa 3D nel core (D017, passo livelli `5 mm`), analisi in Web Worker, scene graph 3D puro (`scene3d.ts`), viewport 3D Three.js/R3F line-art (`frameloop="demand"`) affiancata ai Piani 2D con toggle rapidi, tutti e 4 gli stili D010, 4 fixture benchmark (`benchmark_koi_wave`, `benchmark_dino_walk`, `benchmark_hand_crank_bird`, `benchmark_woodpecker`), silhouette di cilindri e coni tronchi, baseline Playwright `toHaveScreenshot` del canvas su Linux e misura dei render WebGL effettivi (`viewport3d.spec.ts`).

### M4 — Volumi, aperture e collisioni

* **Deliverable:** proxy (box, cilindro, piano), mesh di riferimento importata e scalata, `safe_zone`, `forbidden_zones`, `exit_ports` come corridoi, inviluppi semplificati, campionamento adattivo, report con `θ` critico, `automa.report.json`.
* **Fatto quando:** fixture costruiti apposta per sbagliare (ruota che esce dalla `safe_zone`, leva che urta il guscio, asta fuori dall'apertura) vengono segnalati all'angolo giusto, e l'esempio v0.5 insieme ai fixture benchmark (`spec.md` §4.1) risultano validi.
* **Stato:** completata — motore analitico 3D puro in `packages/core/src/collisions/` (OBB con SAT 15 assi, cilindri orientati, lastre del guscio + corridoi `exit_ports`, inviluppi via `partWorldFrame` D017, campionamento adattivo su `base_step_deg`), generatore `automa.report.json` (`report.ts`, CLI `--report`, export PWA), importazione e scalatura mesh STL/OBJ nella PWA (`meshLoader.ts`, `meshStore.ts`, `MeshImportField.tsx`), 5 fixture negativi in `fixtures/invalid/`, tutti i 7 fixture di riferimento (esempio + 4 benchmark) validi, `PENDING_RULES` vuoto, test unitari/`fast-check`/CLI/E2E (`collisions.test.ts`, `meshLoader.test.ts`, `collisions.spec.ts`).

### M5 — Calibrazione, raccordi ed export dalla PWA

* **Deliverable:** generatore di provini (valori in rilievo o tacche) per parametro; mappatura delle scelte sulle tolleranze globali e override; raccordi stampabili; **SVG/DXF 1:1** (ingranaggi con gioco, camme — incluso doppio contorno a canale per `return: "positive"` — dime, pannelli); **STL** delle parti estruse via `manifold-3d`; IR di fabbricazione; verifica che il cerchio di piede delle ruote non intacchi l'albero (raggio di piede > raggio dell'albero + margine);
  * **spike Forma (D014)**: stesso IR (coppia di ingranaggi, camma, provino con testo in rilievo, guscio con `shell`/`bevel`) passato a Forma WASM; confronto con `manifold-3d` su tenuta stagna, scostamento dal profilo, tempi, peso del bundle e 3MF in slicer. Esito → D014 accettata o respinta.
* **Fatto quando:** un provino stampato porta a una tolleranza scelta nel tool, una coppia di ingranaggi più la camma (esportate in STL e stampate) girano senza impuntamenti, e i fixture benchmark esportano profili/STL validi.
* **Stato:** **M5a e M5b implementate, verifica fisica da fare** — `packages/core` (verifica `gear_root_hits_shaft` / `gear_root_margin_thin`, doppio contorno a canale `camPositiveTrack2D` con gioco radiale per lato e controllo `cam_positive_requires_roller`), `packages/fabrication` (IR `ir_version: 1` con ingranaggi, parametri conici per M7, link planari/onde con asola della leva del glifo oscillante e giogo asolato dello scotch yoke, camme standard e `positive`, alberi stampati con `d_flat` sul proprio `span` e gole `circlip`, pannelli a incastro complementare (angoli rientrati sull'intersezione delle linee di base, partizione esatta del guscio verificata in 3D) con `exit_ports` orientati/ellittici, dime di foratura 2D, provini `embossed` con cifre vettoriali in rilievo da 4 mm (tratto ≥ 0,8 mm) e `notches`, mappatura su `tolerances.global` e `tolerances.overrides` (solo i parametri coerenti con il `joint_type`), applicata al documento corrente dello store, export offline SVG 1:1, DXF 1:1 e STL binario watertight via `manifold-3d` WASM), pannello **Esporta** e azioni calibrazione con undo atomico nella PWA, test unitari (`fabrication.test.ts`) ed E2E (`fabrication.spec.ts`); **spike M5b (D014 accettata)**: adapter opzionale `@da/fabrication/forma` su `sculta-3d@0.4.6` (ex `forma-3d`) sullo stesso IR con benchmark comparativo (`forma-spike.test.ts`: 100% watertight, scostamento profilo ≤ `0,0001 mm`, volume identico a `manifold-3d`, export `.3mf` in `millimeter`, guscio `bevel`+`shell`, PNG/SVG zero-GPU; `manifold-3d` confermato primario per velocità 3×–8× e peso WASM 2,6× minore).
  * **Follow-up tracciati:** tenoni e collari/fermi stampati per alberi in tondino metallico; calcolo dell'IR nel Web Worker su progetti grandi; spostamento delle costanti di fabbricazione (spessore camme/link, pin di base dei provini) nelle Impostazioni o nello schema; **fasatura del piatto a D**: riferimento angolare del piatto rispetto a `θ = 0` per manovelle, eccentrici e camme, e fori a D ruotati per stadio nelle `multi_phase_wave` (oggi solo un avviso se gli stadi cadono sullo `span` di un `d_shaft`); **membri mancanti**: cursori e guide di `slider_crank` / `scotch_yoke`, biella triangolare con il `coupler_point` del 4-bar, cedente e leva della camma, staffe dei perni fissi; verifica fisica dei criteri "Fatto quando" (provino, coppia di ingranaggi + camma stampati, pannelli assemblati, apertura `.3mf` in slicer).

### M6 — Sintesi semplificata "motion-first"

* **Deliverable:**
  * catalogo dei candidati per tipo di moto (`spec.md` §3.2) con dimensionamento in forma chiusa: ingranaggi per un rapporto, eccentrico/glifo/biella-manovella per un'ampiezza, glifo oscillante e 4-bar manovella-bilanciere per ampiezza + rapporto dei tempi;
  * **camma generata direttamente dalla curva del moto**;
  * 4-bar per traiettoria: ottimizzazione numerica su una traiettoria disegnata (risultato approssimato, con scarto mostrato);
  * UI: "descrivi il moto → scegli tra i candidati → il meccanismo entra nel progetto".
* **Fatto quando:** partendo solo dai `motions` dell'esempio, il sistema propone una camma e un 4-bar equivalenti a quelli dell'esempio (scarto entro soglia).
* **Stato:** completata — modulo `packages/core/src/synthesis/` (`synthesizeMotion`, `synthesizeFromProjectMotion`, `applySynthesisCandidate`: `crank_direct`/`spur_pair` per `rotate`, `eccentric`/`scotch_yoke`/`slider_crank` per `translate`, `slotted_lever`/`four_bar` simmetrico e a ritorno rapido per `oscillate`, `radial_cam` generata direttamente da `keys`/`params` con dimensionamento automatico del raggio base, `four_bar` per traiettoria chiusa `path` via ottimizzazione numerica deterministica multi-start + Nelder-Mead con proiezione lineare del `coupler_point`, riduzione automatica `spur_pair` + albero secondario se cambia il periodo), CLI `pnpm synthesize`, dialog **Sintesi** nella PWA con editor traiettoria 2D (`PathSketcher`), anteprima curve SVG (`MotionPreviewSvg`) e inserimento con undo atomico, fixture `fixtures/synthesized_walking_path.automa.json`, test unitari/`fast-check` (`synthesis.test.ts`) ed E2E Playwright (`synthesis.spec.ts`).

### M7 — Backend locale e STEP

* **Deliverable:** FastAPI + `build123d`; dall'IR a solidi STEP (ruote con mozzo e foro calibrato, camme, alberi a D, gole, boccole); solidi dei conici con gioco circolare (tolleranze effettive, come per le cilindriche); collegamento PWA ↔ backend con indicatore di stato.
* **Fatto quando:** gli STEP dell'esempio si aprono in un CAD esterno con le quote attese, e i test pytest sui volumi passano.
* **Stato:** **implementata** (verifica manuale in CAD esterno da confermare) — `packages/fabrication` esteso con operazione `boss` (mozzi sulle ruote cilindriche e flangia delle boccole, coerente tra `manifold-3d`, Forma e `build123d`), categoria `bushing` (boccole di scorrimento calibrate con `running_clearance_radial`, flangia di battuta e manicotto lungo quanto la parete; quote uniche in `bushingSpec`, usate anche dalle dime di foratura, il cui foro accoglie il manicotto con `press_fit_radial` del supporto) e `d_flat_depth_mm` sui `bevel_params`; `backend/` con `build123d` (OpenCascade), modelli Pydantic v2 (`app/models.py`), builder B-Rep per tutte le categorie IR (`app/cad/builder.py`, `primitives.py`), generatore 3D conici a 90° (`app/cad/bevel.py`) che costruisce il solido dal contorno dei denti al tallone calcolato nel core (`bevelHeelProfile3D`: Tredgold sul cono posteriore con gioco circolare effettivo, trasportato in `bevel_params.heel_profile_mm`, IR `ir_version: 2`, D008) con loft rigato verso il vertice, rifilatura con il grezzo, mozzo e foro, endpoint stateless `/api/export/step`, `/api/export/step-bundle` (ZIP + `manifest.json`) e `/api/export/stl` (inclusi conici); PWA con store condiviso `useBackendStatus`, `BackendStatus` con refresh e `ExportDialog` con STEP singolo, pacchetto `.zip`, STL conici e degradazione offline pulita; suite `pytest` (`test_cad_step.py`: volumi analitici, round-trip `import_step`, gioco circolare conici, raggi di testa/piede al tallone sul cono posteriore per δ < 45°, = 45° e > 45°, coppia conica montata senza interferenza, API; profili conici letti dai golden generati dal core) e test di contratto IR TS ↔ Pydantic su tutti i fixture (`test_ir_contract.py` sui golden di `packages/fabrication/test/ir-golden.test.ts`) ed E2E Playwright (`backend-step.spec.ts` su backend reale + offline).
  * **Follow-up tracciati:** mozzi (`boss`) delle ruote e dorso dei conici negli inviluppi di collisione M4 (oggi solo in fabbricazione, sempre verso `+Z`); costanti di mozzi, boccole e dorso dei conici nelle Impostazioni o nello schema; eventuale STEP di assieme posizionato con `frame` (utile per M8); messaggi leggibili per gli errori OpenCascade diversi da `ValueError`/`RuntimeError`; verifica manuale degli STEP dell'esempio in un CAD esterno.

### M8 — Bridge Blender (unidirezionale)

* **Deliverable:** pacchetto di export con manifest e `params_hash`; addon di import con proprietà `automa_id`; rispetto di `locked_manual_edits`; report d'impatto alla reimportazione; oggetti di controllo predisposti per la fase bidirezionale; Blender MCP per la verifica da parte dell'AI.
* **Fatto quando:** la testa dell'esempio viene sezionata e scolpita in Blender, il rapporto degli ingranaggi viene cambiato nella PWA, e la reimportazione aggiorna la meccanica, conserva la scultura e segnala l'impatto.
* **Stato:** completata — `packages/fabrication/src/blender.ts` (`buildBlenderManifest`, `blender_manifest_version: 1`: pose 3D assemblate a `θ = 0` via D017, `params_hash`, driver `shaft_rotation`, oggetti di controllo `ctrl_*` bloccati di default e riepilogo trasmissioni/collisioni) + CLI `pnpm export-blender`; backend `POST /api/export/blender-bundle` (unico generatore del pacchetto `.zip` con `automa.json`, `manifest.json` e `meshes/*.stl` via `build123d`, inclusi i conici dentati 3D); PWA (`ExportDialog` con pulsante **Pacchetto Blender (.zip)**); addon Blender 4.2+ / 5.x `blender/digital_automata_bridge/` (logica pura `core/` testata da `pytest` in CI + strato `bpy` `ops/` in unità 1:1 mm, protezione automatica per `locked_manual_edits`, split e scultura, report d'impatto JSON/Markdown e pannello sidebar `Digital Automata`); fixture variante `fixtures/pedestal_head_and_leg_reimport.automa.json`; verifica automatizzata su Blender 5.1.1 reale (`pnpm verify:blender`, configurabile via `BLENDER_PATH` in `.env.local`) e test E2E Playwright (`blender-export.spec.ts`).

### M9 — Round-trip bidirezionale Blender, animazione completa e unificazione `pose3d`

* **Deliverable:**
  * unificazione di tutte le pose 3D nel core (`packages/core/src/pose3d.ts`, estensione D017: alberi, cilindrici, conici, cremagliera, camme, planari, onde) condivisa tra viewport 3D (`scene3d.ts`) e manifest Blender (`blender.ts`) con test di parità;
  * schema `0.7.0` (`parts[].blender.role`, migrazione `0.6.0 → 0.7.0`, decisione **D018**);
  * manifest Blender v2 (`blender_manifest_version: 2`) con animazione campionata (`sampled_frames`, quaternioni continui) per bielle, bilancieri, gioghi, cremagliere e `parts[]` mobili → `Action` nativi Blender con keyframe e loop `CYCLES` sincronizzati con la timeline e `theta_deg`;
  * motore patch RFC 6902 nel core (`packages/core/src/patch.ts`, allowlist D009, anteprima diagnostica + collisioni M4) e CLI `pnpm apply-patch`;
  * addon Blender bidirezionale (`core/patch.py`, `ops/exporter.py`): sblocco esplicito controlli, marcatura nuove parti decorative, esportazione `automa.patch.json`;
  * dialogo PWA `PatchReviewDialog` (diff per operazione, selezione parziale, anteprima live, undo atomico) + gestione errori OpenCascade leggibile nel backend.
* **Fatto quando:** in Blender tutta la macchina si anima lungo il periodo macchina, i controlli sbloccati e una nuova parte decorativa esportano `automa.patch.json`, `pnpm apply-patch` e il `PatchReviewDialog` nella PWA validano e applicano in tutto o in parte la proposta con undo atomico.
* **Stato:** completata (`packages/schema` v0.7.0, `packages/core/src/pose3d.ts` + `patch.ts`, `packages/fabrication/src/blender.ts` v2, `backend/`, `blender/digital_automata_bridge/`, `apps/web/src/blender/PatchReviewDialog.tsx`, `fixtures/pedestal_head_and_leg_patch.json`, `verify_m9_roundtrip.py`, `blender-patch.spec.ts`).

### M10 — Composizione cinematica DAG, alberi oscillanti, gerarchia mobile e alberi a gomiti (post-MVP, D019)

* **Deliverable:**
  * schema `0.8.0` con migrazione `0.7.0 → 0.8.0` e regole strutturali per `shafts[].driven_by`, `shafts[].crank_throws`, `mechanisms[].parent_attach` e `parent_offset` (inclusa `parent_attach_axis_mismatch`);
  * grafo cinematico DAG con ordinamento topologico e rilevamento cicli (`kinematic_cycle`), alberi oscillanti (`mode: "oscillating"`) con propagazione a `rack_pinion` alternati e meccanismi a valle;
  * gerarchia mobile `parent_attach` a semantica assoluta (D019) nel core (`mechanismInputAngleDeg`, `mechanismPlaneAt`), collisioni, viste 2D/3D e avviso `parent_attach_off_shaft`;
  * alberi a gomiti (`crank_throws`) su collisioni M4, viewport 3D, contratto IR `ir_version: 3` (`crank_params`), STL watertight (`manifold-3d`), STEP (`build123d`) e dime 2D di piegatura;
  * API `pose3d.ts` di M9 estesa agli alberi oscillanti e ai meccanismi figli; in Blender posa campionata per gli organi non riducibili a un driver `shaft_rotation`;
  * UI editor/valori calcolati aggiornata e 3 nuovi fixture validi (`oscillating_rack_and_chain`, `articulated_koi_spine`, `crankshaft_wire_walker`) + 2 fixture negativi (`kinematic_cycle`, `crank_throw_overlap`), E2E `m10-composition.spec.ts`.
* **Fatto quando:** tutti i nuovi fixture passano `pnpm validate` senza errori, i negativi falliscono sui codici attesi, la parità 3D viewport ↔ Blender regge su tutti i fixture, l'albero a gomiti esporta STL watertight e STEP valido, e `pnpm check` è verde.
* **Stato:** completata.

---

## 3. Dopo M10

Vedi `futures_ideas.md`: streaming live WebSocket verso Blender, tiranti flessibili, ingranaggi esclusi da D004, meccanismi intermittenti, anteprima fisica, CAD in WASM.
