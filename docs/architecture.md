# architecture.md — Architettura, Stack e Pipeline di Export (v0.5)

> Novità v0.5: stack definito (D007), backend Python locale al posto di WASM-CAD nell'MVP, geometria 2D unica nel core TS (D008), rendering delle linee nascoste (D010), impostazioni, analisi del round-trip con Blender (D009), gravità senza motore fisico (D006).

## 1. Principi architetturali

* **Core cinematico deterministico:** ogni posizione è una funzione pura di `θ` (angolo dell'albero principale). Niente integrazione nel tempo: scrub avanti/indietro esatto, risultati riproducibili, test semplici.
* **`automa.json` fonte di verità:** contiene solo **dati di progetto**. Valori derivati (rapporti, interassi calcolati, stato di collisione, report) si ricalcolano e non si salvano; eventuale cache in `*.automa-cache.json` (ignorata da git).
* **Una sola implementazione della geometria 2D** (D008): profili di ingranaggi, camme e membri nascono in `packages/core`; export e backend li consumano.
* **Offline prima:** progettazione, simulazione, validazione ed export SVG/DXF/STL funzionano nella PWA senza backend. Il backend serve solo per STEP e Blender.
* **Rigenerabile vs manuale:** le parti parametriche si rigenerano; le parti con `locked_manual_edits: true` o già sezionate in Blender non vengono mai sovrascritte, solo segnalate.

---

## 2. Stack

### 2.1 Frontend (PWA)

| Ambito | Scelta | Motivo |
| --- | --- | --- |
| Linguaggio / build | TypeScript strict, Vite, `vite-plugin-pwa` | build veloce, PWA installabile e offline |
| UI | React 19 + componenti shadcn/ui (Radix) + Tailwind | ecosistema ampio, ben noto all'AI, pannelli accessibili |
| 3D | Three.js via `@react-three/fiber` + `drei` | Three.js con integrazione dichiarativa; il core resta indipendente da React |
| Stato | Zustand (+ `zundo` per undo/redo) | aggiornamenti transitori ad alta frequenza durante lo scrub |
| Schema e validazione | Zod 4 → JSON Schema generato | stessa definizione per TS, Python e documentazione |
| Geometria 3D / booleane / STL | `manifold-3d` (WASM) | estrusioni e booleane robuste per STL e anteprima dei fori |
| Collisioni 3D | `three-mesh-bvh` + inviluppi analitici | veloce sugli inviluppi semplificati |
| Export 2D | SVG nativo, DXF con libreria TS (`@tarikjabiri/dxf`) | offline |
| Persistenza | File System Access API (apri/salva cartella progetto) + IndexedDB (impostazioni, recenti, autosalvataggio) | file reali versionabili con git; il salvataggio riscrive `automa.json` con rientro di 2 spazi (identità semantica, non testuale); senza la API si ripiega su input file e download |
| Qualità | Biome (format + lint), Vitest, fast-check, Playwright, lefthook | vedi `development.md` |
| Adapter opzionale (in valutazione) | Forma WASM (D014) | gusci, parti decorative, testo in rilievo, 3MF, anteprime per l'AI; dietro la stessa interfaccia dell'IR |

**Browser di riferimento:** Chromium (Chrome/Edge), necessario per la File System Access API. Strumento personale (D001): nessun obbligo di supporto per altri browser.

### 2.2 Backend locale

| Ambito | Scelta |
| --- | --- |
| Runtime | Python 3.12, gestito con `uv` |
| API | FastAPI su `127.0.0.1` (porta da `.env.local`), CORS limitato all'origine della PWA |
| Solidi B-Rep e STEP | `build123d` (OpenCascade) |
| Modelli dati | Pydantic v2 generati da `automa.schema.json` (`datamodel-code-generator`) |
| Test | pytest, Ruff |

### 2.3 Blender

Addon Python (`bpy`) che importa il pacchetto di export: assi, proxy, mesh STL/STEP e driver angolari. Nella Milestone 8 si aggiunge Blender MCP per permettere all'AI di ispezionare la scena.

---

## 3. Moduli

```mermaid
flowchart LR
    subgraph PWA["PWA (browser)"]
      UI["apps/web<br/>Editor, Timeline, Viewport, Impostazioni"]
      CORE["packages/core<br/>Grafo cinematico, meccanismi, ingranaggi,<br/>camme, gravità, collisioni, sintesi"]
      FAB["packages/fabrication<br/>Profili 2D, IR di fabbricazione,<br/>SVG / DXF / STL"]
      SCH["packages/schema<br/>Zod, JSON Schema, migrazioni"]
    end
    UI --> CORE
    UI --> FAB
    CORE --> SCH
    FAB --> CORE
    FAB -- "IR di fabbricazione (JSON)" --> BE["backend/<br/>FastAPI + build123d → STEP"]
    FAB -- "pacchetto export" --> BL["blender/<br/>Addon import"]
```

1. **`packages/schema`:** definizione Zod di `automa.json`, generazione di `automa.schema.json`, migrazioni `vN → vN+1`, validatore CLI.
2. **`packages/core`** (TS puro, nessuna dipendenza da DOM o React, eseguibile in Node e in Web Worker):
   * **grafo cinematico**: drive → alberi → trasmissioni → meccanismi → uscite → parti; calcolo di rapporti, versi e periodo macchina;
   * **solutori** per ogni tipo di meccanismo (forma chiusa dove esiste), con diagnostica (Grashof, angolo di trasmissione, chiusura);
   * **ingranaggi**: evolvente, spostamento di profilo, sottotaglio, ricoprimento, gioco; cremagliera; conici (cono primitivo, approssimazione di Tredgold; in M1–M5 inviluppo conico per cinematica/collisioni, contorno dei denti al tallone sul cono posteriore calcolato nel core con `bevelHeelProfile3D` e trasportato nell'IR, da cui il backend M7 costruisce i solidi dentati 3D);
   * **camme**: leggi di moto, profilo per ogni cedente, angolo di pressione, raggio di curvatura;
   * **gravità**: verifiche analitiche (D006);
   * **posa 3D unica (D017)**: `resolveAttachFrame` / `partWorldFrame` (`packages/core/src/pose3d.ts`) che restituiscono la terna rigida destrorsa nello spazio mondo per ogni `PartAttach` (incluso passo livelli `DEFAULT_LAYER_STEP_MM = 5 mm`), consumata da viewport 3D (M3), collisioni (M4), IR (M5) e Blender (M8);
   * **collisioni**: inviluppi, campionamento adattivo, report per angolo;
   * **sintesi** (Milestone 6, `packages/core/src/synthesis/`): catalogo dei candidati e dimensionamento; `synthesizeMotion` ordina per validità → scarto entro soglia (`10%` dell'escursione, minimo `0,5 mm`/`0,5°`) → semplicità → scarto, e con un documento di progetto marca non validi i candidati che, inseriti, violerebbero schema o regole strutturali; `applySynthesisCandidate` inserisce il candidato in modo puro (riduzione con albero secondario e ruota scostata dal piano del meccanismo, vecchio bersaglio di un moto disabilitato). CLI `pnpm synthesize`.
3. **`packages/fabrication`:** profili 2D con tolleranze applicate, raccordi, provini, **IR di fabbricazione** (profili + operazioni), export SVG/DXF/STL.
4. **`apps/web`:** editor, timeline, viewport, impostazioni. Il calcolo del ciclo completo e delle collisioni gira in un **Web Worker** per non bloccare l'interfaccia.
5. **`backend/`:** riceve l'IR, costruisce i solidi, restituisce STEP (e STL ad alta qualità per i conici).
6. **`blender/`:** addon di import.

---

## 4. Viewport e linee nascoste

* Camera **ortografica** con `OrbitControls`; Home = vista isometrica (azimut 45°, elevazione ≈ 35,26°) che inquadra esattamente la scena mostrata (θ = 0, con esploso e zone correnti) sul lato più vincolante del canvas, con margine dell'8% per lato (`fitView` / `fitZoom` in `scene3d.ts`). Finché l'utente non ruota, sposta o zooma, l'inquadratura si ricalcola anche al ridimensionamento del canvas (toggle 2D/3D, finestra); dopo un'interazione resta ferma fino al prossimo Home.
* Ogni oggetto ha tre livelli di rendering:
  1. **superfici** bianche che scrivono solo la profondità (oppure semitrasparenti in vista esplosa);
  2. **spigoli visibili** (`EdgesGeometry` con soglia d'angolo + pass di silhouette/contorno per superfici curve come alberi, cilindri e rulli, linee spesse `LineSegments2`) con test di profondità normale;
  3. **spigoli nascosti** con test di profondità invertito (`GreaterDepth`), materiale tratteggiato e opacità ridotta.
* Lo stile del livello 3 viene da **Impostazioni** (`hidden` / `dashed_translucent` / `dashed` / `visible`), come colori, spessori e soglia d'angolo.
* Evidenziazione: colore dedicato sulla selezione e sugli elementi in allarme (collisione, angolo critico).
* **Rendering on-demand (`frameloop="demand"`):** `<Canvas>` ridisegna solo su variazione di stato React o interazione `OrbitControls`, azzerando il carico a scena ferma. Convenzione per M4+: qualunque modifica imperativa a oggetti Three.js fuori dal ciclo di render React (es. inviluppi o evidenziazioni di collisione) deve chiamare esplicitamente `invalidate()`.

---

## 5. Pipeline di export

```mermaid
flowchart LR
    JSON["automa.json"] --> CORE["core: valuta il periodo macchina"]
    CORE --> FAB["fabrication: profili + tolleranze + raccordi"]
    FAB --> SVG["SVG / DXF (PWA)"]
    FAB --> STL["STL via manifold-3d (PWA)"]
    FAB --> IR["IR di fabbricazione"]
    IR --> STEP["STEP (backend build123d)"]
    FAB --> PKG["Pacchetto Blender<br/>(automa.json + mesh + manifest)"]
```

* **IR di fabbricazione:** per ogni parte, profili 2D (polilinee ad alta risoluzione + archi dove esatti), operazioni (estrusione, fori calibrati, piatto a D, gola, smusso), materiale e processo. Il backend non ricalcola né la cinematica né i profili dei denti (D008) e resta **stateless via HTTP**: la PWA invia l'IR (ed eventuali mesh) nel payload POST e riceve i file generati (STEP/zip) da salvare tramite File System Access API, senza dipendere da percorsi assoluti su disco.
* **Contratto IR (`ir_version: 2`):** i tipi TS (`packages/fabrication/src/types.ts`) e i modelli Pydantic (`backend/app/models.py`, `extra="forbid"`) cambiano insieme e la versione sale a ogni modifica incompatibile. Dalla versione 2 i `bevel_params` delle ruote coniche portano `heel_profile_mm`: contorno chiuso CCW dei denti al tallone sul cono posteriore (Tredgold, gioco circolare `backlash_circular_mm / 2` per ruota), punti 3D in mm nel riferimento della ruota (asse `+Z` verso il vertice, primitivo al tallone su `z = 0`, vertice in `z = heel_distance_mm`). Il backend fa solo loft rigato verso il vertice, rifilatura con il grezzo di rivoluzione (da grandezze scalari), mozzo e foro. I golden in `backend/tests/golden/` (IR di tutti i fixture e casi conici) sono generati da `packages/fabrication/test/ir-golden.test.ts` e verificati da `pytest` (`test_ir_contract.py`); dopo una modifica voluta all'IR si rigenerano con `pnpm --filter @da/fabrication exec vitest run test/ir-golden.test.ts -u`.
* Il **manifest** del pacchetto Blender elenca ogni parte con `id`, hash dei parametri che l'hanno generata e trasformazione: serve al report d'impatto.

---

## 6. Round-trip con Blender

### 6.1 MVP: unidirezionale

1. La PWA (tramite `POST /api/export/blender-bundle` sul backend locale) esporta `<progetto>_blender.zip` contenente `automa.json`, `manifest.json` (`blender_manifest_version: 1`, unità `mm` 1:1, oggetti con `automa_id`, `params_hash`, `role`, `frame` a `θ = 0`, `local_mesh_offset`, eventuale `driver`, lista `controls[]`, riepilogo `transmissions[]` e `collisions`) e `meshes/*.stl` generati da `build123d` (inclusi i conici dentati 3D).
2. L'addon crea o aggiorna una collezione per progetto (`DA_<progetto>`) con sottocollezioni `Mechanical`, `Shell` e `Controls`, impostando la scena in millimetri 1:1 (`scale_length = 0.001`). Ogni oggetto porta come proprietà personalizzate `automa_id`, `params_hash`, `role` (`mechanical` / `shell` / `control`), `automa_locked`, `automa_imported_mesh_digest` ed eventuale `automa_split_parent`.
3. Alla reimportazione: le parti meccaniche non bloccate con `params_hash`, `frame` o `driver` variati si sostituiscono; quelle bloccate (`locked_manual_edits`), scolpite o sezionate (figli marcati con `automa_split_parent`) restano intatte, e l'addon produce un **report d'impatto** JSON/Markdown (assi spostati, interassi/rapporti cambiati, punti di attacco mossi, parti conservate, nuove collisioni con il guscio).

### 6.2 Quali modifiche in Blender toccano la struttura

| Modifica in Blender | Effetto sul progetto | Gestione futura |
| --- | --- | --- |
| Scultura, dettagli, materiali, *split* in pezzi stampabili | nessuno sulla cinematica | resta solo in Blender; i pezzi ereditano `automa_id` del padre con suffisso |
| Nuova forma del guscio | cambia volumi e collisioni | la mesh rientra come `imported_mesh` del proxy (possibile già nell'MVP con import manuale) |
| Spostamento di un'apertura | cambia un `exit_port` | proposta di modifica |
| Spostamento di perni, assi, punti di attacco | cambia la cinematica | proposta di modifica tramite oggetti di controllo dedicati |
| Nuova parte decorativa attaccata a un'uscita | aggiunge una `part` | proposta di modifica |

### 6.3 M9: bidirezionale tramite proposte su file (`automa.patch.json`, D009, D018)

* Gli elementi strutturali sono **oggetti di controllo** (`safe_zone`, `forbidden_zones`, `exit_ports`, `shaft_axis`, `ground_pivot`, `attach_frame`), bloccati di default in Blender e sbloccabili esplicitamente dalla sidebar `Digital Automata`.
* Il manifest v2 (`blender_manifest_version: 2`) trasporta anche `animation` (`sampled_frames`) per tutti i corpi mobili non guidati da una pura rotazione d'albero, così che l'intera macchina si animi in Blender tramite `Action` nativi.
* L'addon confronta lo stato corrente dei controlli (e delle eventuali nuove parti decorative) con il manifest e scrive `automa.patch.json` (`patch_version: 1`, operazioni JSON Patch RFC 6902). Blender non scrive mai `automa.json` direttamente (D009).
* La PWA (`PatchReviewDialog`) e la CLI (`pnpm apply-patch`) importano la patch, verificano l'allowlist D009, validano schema + cinematica + collisioni M4 e mostrano un diff interattivo da accettare in tutto o in parte in un solo passo di undo.
* Trasporto live futuro: eventuale WebSocket locale verso il backend (→ `futures_ideas.md` §2).

---

## 7. Gravità e simulazione fisica

* Il core **non** usa un motore fisico (D006). La gravità entra come vettore `world.gravity` e alimenta verifiche analitiche: distacco del cedente, ritorno impossibile, parti non vincolate.
* Motivi per non usare Box2D/Rapier nel core: giunti e contatti camma/ingranaggio instabili, impossibilità di scrub all'indietro, deriva numerica, test non deterministici, accoppiamento 2D/3D complicato.
* Spazio futuro: **anteprima fisica** opzionale e separata (Rapier 2D/3D in WASM) per visualizzare rimbalzi o cadute libere, alimentata dal core ma senza retroazione sul progetto.
