# schema_json.md — Schema Dati e Formato di Progetto (v0.8)

> Novità v0.8 (M10, D019): composizione cinematica DAG con alberi oscillanti (`shafts[].driven_by`), gerarchia mobile (`mechanisms[].parent_attach` / `parent_offset`, semantica assoluta) e alberi a gomiti (`shafts[].crank_throws`); migrazione `0.7.0 → 0.8.0` senza trasformazioni (campi tutti facoltativi).
>
> Novità v0.7 (M9): campo esplicito `parts[].blender.role` (`"mechanical" | "shell"`), migrazione automatica `0.6.0 → 0.7.0`. (v0.6: unione discriminata su `CamFollower`, `rack_pinion`, `multi_phase_wave` 4-bar, regole camme, migrazione `0.5.0 → 0.6.0`.)

## 1. Obiettivo

`automa.json` è la **fonte di verità** del progetto: leggibile, versionabile con git, validata da `automa.schema.json` (generato da Zod in `packages/schema`). Contiene **solo dati di progetto**: tutto ciò che si può ricalcolare (rapporti, interassi, periodo macchina, stato di collisione, allarmi) non si salva.

---

## 2. Convenzioni

* **Lunghezze** in mm; **angoli** in gradi; **tempo** in s; accelerazioni in mm/s².
* **Sistema di riferimento** destro `(X, Y, Z)`, origine al centro della base del supporto. Piedistallo: `Z` verso l'alto. Parete: `Y` uscente dalla parete, `Z` verso l'alto.
* **Verso di rotazione e avanzamento di `θ`:** `ccw` = positivo secondo la regola della mano destra attorno al vettore `axis` (cioè antiorario guardando dalla punta del vettore verso l'origine); `cw` = negativo. Sulla timeline, `θ ∈ [0, periodo macchina]` avanza nel verso dichiarato dal drive collegato a `timeline.master_shaft_id`.
* **Rapporto con segno di un albero:** il core ricava per ogni albero un rapporto esatto `k = p/q` (dai denti) tale che la sua rotazione attorno al proprio `axis` valga `k · θ`; per l'albero principale `k = ±1` (segno = verso del drive). Il periodo macchina è `360° × mcm(q)`. Non si salva: è un valore derivato.
* **Quote assiali:** `axial_position` (di meccanismi e trasmissioni) e `span` sono misurati lungo l'`axis` dell'albero a partire dalla sua `position`. Per una trasmissione la quota si riferisce all'albero motore.
* **Versi nelle trasmissioni:** una `spur_pair` (esterna) inverte il verso rispetto all'asse comune: `k₂ = −k₁·z₁/z₂` con `axis` concordi, `+k₁·z₁/z₂` con `axis` opposti. Una `bevel_pair_90` ha il vertice dei coni nel punto in cui gli assi si incontrano; la ruota motrice sta a `axial_position` sul suo albero (quota del piano del cerchio primitivo al **tallone**, che deve distare `m·z₂/2` dal vertice), la condotta sul lato del vertice verso cui si estende lo `span` dell'albero condotto (se lo `span` attraversa il vertice vale il lato più lungo, con avviso). Con i versori `e₁`, `e₂` orientati dal vertice verso le ruote, `ω₂·e₂ = −(z₁/z₂)·ω₁·e₁`. Per `rack_pinion`, la linea primitiva della cremagliera sta sul lato `−(axis × rack_direction)` a distanza `m·z/2 + profile_shift_pinion·m` dall'asse del pignone: una rotazione positiva (`ccw`) del pignone trasla la cremagliera lungo `+rack_direction` con `s(θ) = (m·z/2)·k·θ` (in radianti), ancorata a `s(0) = 0`; per montare la cremagliera sul lato opposto si inverte `rack_direction`. Nel profilo 2D e nelle viste la barra è montata centrata a metà corsa del periodo macchina `P`, con centro derivato `u₀ = −s(P)/2` (0 se l'albero non è mosso) e denti ancorati alla fase di ingranamento a `u = 0` (`s(θ)` per i `motions` resta ancorato a `s(0) = 0`).
* **Piano di un meccanismo e livelli (`layer`):** perpendicolare all'albero d'ingresso, origine sull'asse dell'albero alla quota `axial_position + layer × 5 mm` (`DEFAULT_LAYER_STEP_MM = 5 mm` lungo `axis`, convenzione condivisa tra M3–M8); asse locale `u` dichiarato (`u_axis`), `v = axis × u`. Coordinate locali `[u, v]`. Tutte le pose 3D di `parts[].attach` passano dall'API unica `resolveAttachFrame` / `partWorldFrame` in `packages/core/src/pose3d.ts` (D017).
* **Alberi oscillanti (`driven_by`, v0.8):** un albero con `driven_by` non riceve il moto da un drive ma dal membro angolare `member` del meccanismo `mechanism_id` (vedi «Valore scalare dei membri»): il suo angolo vale `α(θ) = r · (angolo del membro + angle_offset_deg)`, con `r` il rapporto con segno di eventuali trasmissioni a valle (`1` sull'albero pilotato direttamente). L'angolo del membro è quello nel sistema mondo attorno all'asse del suo piano (per un meccanismo figlio, angolo locale + rotazione del piano). Non ha un rapporto costante: il periodo macchina resta quello degli alberi continui (D017 punto 3) e per `rack_pinion` la traslazione segue `s(θ) = (m·z/2)·(α(θ) − α(0))`.
* **Angolo di manovella:** `φ = α(θ) + phase_offset_deg`, con `α(θ) = k·θ` per un albero continuo (`k` rapporto con segno) e `α(θ)` come sopra per un albero oscillante; `φ` si misura nel piano da `+u` verso `+v` (stesso verso della rotazione positiva dell'albero). Per un meccanismo con `parent_attach` vale la regola della **gerarchia mobile** qui sotto. Le posizioni sono funzioni chiuse di `φ` (D006):
  * `four_bar`: manovella sull'origine, bilanciere sul perno `ground_pivot`; ramo `open` con il perno `B` a sinistra del vettore `A → ground_pivot` (verso `+v` se il perno sta su `+u`), `crossed` a destra;
  * `eccentric` e `scotch_yoke`: corsa = proiezione del centro dell'eccentrico (o del perno) sulla `direction`, cioè sinusoide esatta `e·cos(φ − angolo della guida)`; il `collar_radius` serve solo per l'ingombro del disco;
  * `slider_crank`: cursore sulla retta parallela a `direction` a distanza `guide_offset` (verso `v` ruotato di +90°), dal lato `+direction` rispetto al perno di manovella;
  * `slotted_lever`: la leva ruota attorno a `lever_pivot` passando per il perno di manovella;
  * `radial_cam`: per cedente `translating`, `offset > 0` sposta la guida a **−90°** (a destra) rispetto a `direction` nel piano `[u, v]` (verso favorevole per camme in rotazione `ccw`); per cedente `oscillating`, `assembly_branch` seleziona il lato del braccio rispetto al vettore `origine → pivot` (`open` a sinistra, `crossed` a destra, come nel 4-bar).
* **Gerarchia mobile (`parent_attach`, v0.8, semantica assoluta D019):** il piano di un meccanismo figlio è portato dal frame `P(θ)` del membro padre (un membro di meccanismo oppure la cremagliera di una `rack_pinion`): origine in `P.origin + parent_offset[0]·P.u + parent_offset[1]·P.v + (parent_offset[2] + axial_position)·P.w`, asse del piano `P.w`, `u_axis` espresso nel piano locale `[u, v]` del padre (componente `z` nulla). Gli alberi restano oggetti del mondo: il piano del figlio ruota con il padre di `β(θ)` (angolo del membro padre più l'eventuale rotazione del piano del padre) e l'ingresso del figlio vale `φ = s·α(θ) + phase_offset_deg − β(θ)`, con `s = ±1` il verso dell'albero rispetto all'asse della catena. Una manovella figlia coassiale al perno del padre segue quindi l'albero 1:1 nel sistema mondo. L'albero del figlio deve essere parallelo all'asse della catena (errore `parent_attach_axis_mismatch`); il centro del piano del figlio deve restare sull'asse del suo albero (tolleranza 0,5 mm) e dentro il suo `span` per tutto il ciclo (avviso `parent_attach_off_shaft`). Le escursioni dei membri, i `motions` e le viste 2D di un figlio sono espressi nel suo piano locale.
* **Valore scalare dei membri** (usato da `motions`): angolo in gradi dell'asse `u'` del membro per `crank`, `coupler`, `rocker`, `lever`, `rod` e per `follower` di una `radial_cam` con `motion: "oscillating"`; corsa in mm lungo la guida per `slider`, `rack` e `follower` traslante (`eccentric` o `radial_cam` `translating`); punto `[u, v]` per `coupler_point`. In `multi_phase_wave`, `segment_<n>` espone l'uscita dello stadio (`follower`/`slider` in mm per `eccentric`/`scotch_yoke`; per `four_bar`, `coupler_point` se definito, altrimenti `rocker`).
* **Sistema di riferimento dei `member` collegabili (`parts[].attach`):**
  * `crank`, `rocker`, `lever`: origine sul perno fisso (o asse dell'albero), asse locale `u'` lungo il membro verso l'estremità mobile, asse `w'` parallelo a `axis`;
  * `coupler`, `rod`: origine sul perno lato manovella, asse locale `u'` verso il perno opposto, `w'` parallelo a `axis`;
  * `coupler_point`: origine nel punto di biella (`along`, `normal` nel frame di `coupler`), orientamento solidale alla biella;
  * `follower`, `slider`, `rack`: origine sul punto di riferimento del cedente/cursore (centro rullo o contatto a lift 0 + corsa), asse `u'` lungo la direzione di traslazione (o lungo la leva per cedente oscillante);
  * `segment_<n>`: frame del rispettivo membro d'uscita dello stadio `n` (0-indexed) traslato lungo `axis` di `n × pitch` (per stadio `four_bar`: `coupler_point` se definito, altrimenti `rocker`).
* **Fasi e chiavi:** gli angoli delle camme sono riferiti al **loro** albero su `[0, 360]`; le chiavi dei `motions` sono riferite a `θ` dell'albero principale sull'intervallo chiuso `[0, periodo macchina]` (con `valore(0) == valore(periodo macchina)` per moti ciclici).
* **Moti desiderati:** `rotate` e `oscillate` si applicano ai membri angolari (incluso il `follower` di una camma oscillante), `translate` a `slider`, `rack` e `follower` traslante, `path` (solo con `keys`) a `coupler_point` (e `segment_<n>` di un'onda 4-bar con `coupler_point`). Le `keys` sono valori **assoluti** del membro; la `law` della chiave `j` raccorda il tratto dalla chiave `j−1` (`linear`; `smooth` cicloidale `t − sin(2πt)/2π`; `fast` `t²`; `hold` mantiene il valore precedente e salta alla chiave); prima della prima e dopo l'ultima chiave vale la chiave più vicina. Con `params`, `oscillate` e `translate` descrivono una forma d'onda a media nulla di ampiezza picco-picco `amplitude_*`, periodo `period_deg` (predefinito 360) e minimo a `θ = phase_deg`; `return_ratio = r` dà all'andata la frazione `r/(1+r)` del periodo (semionde cosinusoidali). Il confronto centra la forma d'onda sul punto medio `(max + min) / 2` del moto ottenuto; `rotate` confronta `ratio·θ` con la rotazione accumulata dal membro. Il core campiona `θ` con passo `timeline.base_step_deg`, ridotto se serve perché la manovella avanzi al più di 1° tra due campioni, con un tetto di 36 000 campioni sul periodo macchina (`MAX_MOTION_SAMPLES`): oltre, il passo cresce e la manovella può avanzare più di 1° tra due campioni.
* **Corse delle camme:** `to_lift` (≥ 0) è la posizione **assoluta** del cedente a fine fase a partire dal cerchio base (in **mm** per cedente `translating`, in **gradi** di oscillazione per `oscillating`). Una fase `dwell` deve mantenere l'alzata della fase precedente (con raccordo periodico dall'ultima alla prima fase); `drop` (profilo cicloidale su arco breve, soggetto a verifica di gravità) e `snap` (gradino/rampa di scarico rapido, ammesso solo con ritorno `gravity` o `spring_external`) devono scendere rispetto all'alzata precedente (`to_lift < prev_lift`).
* **Identificatori:** stringhe `snake_case` uniche e stabili; i riferimenti usano sempre gli `id`.
* **Enum:** solo valori singoli (niente `X_or_Y`).

---

## 3. Sezioni

| Sezione | Contenuto |
| --- | --- |
| `schema_version`, `meta` | versione semver dello schema, nome, date, note |
| `world` | gravità (direzione + modulo) |
| `mount` | tipo (`pedestal` / `wall`), dimensioni, `panels` (opzionale: spessore e denti per `laser_panels`), `safe_zone`, `forbidden_zones`, `exit_ports` |
| `timeline` | albero principale, passo base di campionamento |
| `tolerances`, `fasteners`, `calibration_tests` | giochi globali e override, raccordi stampabili, provini |
| `drives` | sorgente di moto collegata a un albero |
| `shafts` | posizione, asse, estensione, diametro, materiale, collocazione |
| `transmissions` | collegamenti albero → albero (ingranaggi) |
| `mechanisms` | trasformazioni albero → uscita (manovelle, eccentrici, 4-bar, camme, onde…) |
| `motions` | moti desiderati, collegati alle uscite dei meccanismi |
| `parts` | volumi proxy collegati a supporto, alberi o membri dei meccanismi; fabbricazione e flag Blender |
| `simulation_overrides` | soglie specifiche del progetto (prevalgono sulle impostazioni utente) |

### 3.1 Tipi di meccanismo e loro uscite

Campi comuni a tutti i meccanismi: `id`, `kind`, `enabled`, `placement`, `shaft_id`, `axial_position`, `u_axis` e, facoltativi, `layer` (intero ≥ 0), `phase_offset_deg`, `parent_attach` (`{ "mechanism_id", "member" }` oppure `{ "transmission_id", "member": "rack" }`, v0.8) e `parent_offset` (`[u, v, w]` in mm nel frame del padre, predefinito `[0, 0, 0]`, v0.8). Con `parent_attach`, `axial_position` si misura lungo `w` del padre e `u_axis` giace nel piano `[u, v]` del padre (vedi §2, «Gerarchia mobile»).

| `kind` | Parametri | Uscite collegabili (`member`) |
| --- | --- | --- |
| `crank_direct` | `radius` | `crank` |
| `eccentric` | `eccentricity`, `collar_radius`, `direction` (guida nel piano `[u, v]`) | `follower` |
| `scotch_yoke` | `crank_radius`, `direction` | `slider` |
| `slider_crank` | `crank`, `rod`, `guide_offset`, `direction` | `slider`, `rod` |
| `slotted_lever` | `crank`, `lever_pivot` (`[u, v]`), `lever_length` | `lever` |
| `four_bar` | `crank`, `coupler`, `rocker`, `ground_pivot` (`[u, v]`), `assembly_branch` (`open` / `crossed`), `coupler_point` facoltativo (`along`, `normal`) | `crank`, `coupler`, `coupler_point`, `rocker` |
| `radial_cam` | `base_radius`, `follower`, `phases` | `follower` |
| `multi_phase_wave` | `stage` (`eccentric`, `scotch_yoke` o `four_bar` con i loro parametri), `segment_count` (≥ 2), `phase_step_deg`, `pitch` | `segment_<n>` |

**Cedente della camma (`follower`):** unione discriminata su `motion` (`translating` / `oscillating`). Campi comuni: `contact` (`knife` / `roller` / `flat`), `roller_radius` (ammesso e obbligatorio solo con `contact: "roller"`), `return` (`gravity` / `spring_external` / `positive`). Variante `translating`: `direction` (obbligatorio, nel piano `[u, v]`) e `offset` facoltativo. Variante `oscillating`: `pivot` (non nullo, nel piano `[u, v]`), `arm_length` e `assembly_branch` (`open` / `crossed`).

**Fasi (`phases[]`):** `from_deg`, `to_deg`, `law` (`dwell`, `cycloidal`, `harmonic`, `polynomial_345`, `drop`, `snap`), `to_lift` (≥ 0; mm per traslante, gradi per oscillante).

### 3.2 Tipi di trasmissione

Campi comuni: `id`, `kind`, `axial_position`, `module`, `pressure_angle_deg`, `face_width`, `driver_shaft_id`.

| `kind` | Parametri | Note |
| --- | --- | --- |
| `spur_pair` | `driven_shaft_id`, `design_mode` (`from_teeth` / `from_center_distance`), `teeth_driver`, `teeth_driven`, `profile_shift_driver`, `profile_shift_driven` | denti ≥ 5 |
| `rack_pinion` | `teeth_pinion`, `profile_shift_pinion`, `rack_direction` (3D, perpendicolare all'albero), `rack_length` | uscita lineare: la cremagliera è collegabile (`member: "rack"`) |
| `bevel_pair_90` | `driven_shaft_id`, `teeth_driver`, `teeth_driven` | alberi a 90° con assi che si intersecano; denti diritti |

### 3.3 Altri campi ed enum

* **`mount.exit_ports[]`:** `id`, `shape` (`cylinder` con `radius` e `length`, oppure `box` con `size`), `mode` (`boolean_subtract` = foro reale nel supporto, `translucent` = solo anteprima), `position`, `axis`. Il corridoio è centrato in `position`; il cilindro ha l'asse lungo `axis`, il box ha `size` nella terna locale `(u, v, w)` con `w = axis` (`size[2]` è la profondità lungo l'asse) e `u`, `v` dati da `orthonormalBasisFromW` (`u` = proiezione di `X` sul piano normale, oppure di `Y` se `axis` è quasi parallelo a `X`; `v = w × u`). Il corridoio deve coprire tutto lo spessore di materiale attraversato (vedi regola 6).
* **`drives[]`:** `kind` (`crank` / `motor`), `shaft_id`, `shaft_end` (`min` / `max`, estremità di `span` su cui agisce), `rpm`, `direction` (`cw` / `ccw`).
* **`shafts[].material`:** `printed`, `steel_rod`, `brass_rod`, `wood_dowel`.
* **`shafts[].driven_by` (facoltativo, v0.8):** `mechanism_id`, `member` (membro angolare: `crank`, `coupler`, `rocker`, `lever`, `rod`, `follower` di una camma oscillante, `segment_<n>` di un'onda `four_bar` senza `coupler_point`) e `angle_offset_deg` facoltativo. Un albero con `driven_by` non può avere anche un drive e non può condividere un ramo di trasmissioni con un drive o con un altro albero oscillante.
* **`shafts[].crank_throws` (facoltativo, v0.8, ≥ 1 elemento):** gomiti integrati di un albero a gomiti, ciascuno con `id`, `axial_span` (`[min, max]` lungo l'albero, strettamente dentro `span`), `radius` (raggio di manovella), `phase_deg` (fase del gomito nel piano locale dell'albero a rotazione nulla) e `pin_diameter` facoltativo (predefinito `diameter`). Gli intervalli non si sovrappongono e non ospitano raccordi `d_shaft`/`circlip`. Nel core l'albero si scompone in perni di banco, guance e perni di manovella (collisioni, viewport, IR `ir_version: 3` con `crank_params`, STL e STEP).
* **`placement`:** `internal`, `external`, `mount`. **`joint_type`:** `running_fit`, `sliding_fit`, `press_fit`, `gear_mesh`, `fixed`.
* **`parts[].attach`:** esattamente una forma tra `{ "mount": true }`, `{ "shaft_id" }`, `{ "mechanism_id", "member" }`, `{ "transmission_id", "member" }`.
* **`parts[].proxy`:** `anchor` (`center` / `min_corner`), `offset` e `shape`: `box` (`size`), `cylinder` (`radius`, `height`, `axis`), `plane` (`size` 2D, `normal`).
* **`parts[].fabrication`:** `process` (`fdm`, `resin`, `laser_panels`, `cnc`, `commercial`), `exports` (`stl`, `3mf`, `step`, `svg`, `dxf`, `blender`).
* **`parts[].blender`:** `split` (booleano), `locked_manual_edits` (booleano), `role` (`"mechanical"` / `"shell"`, introdotto in v0.7.0).
* **`motions[]`:** `target` (`{ "mechanism_id", "member" }` oppure `{ "transmission_id", "member" }`), `kind` (`rotate`, `oscillate`, `translate`, `path`) e **una sola** tra `keys` (≥ 2 chiavi `theta_deg`, `value`, `law` facoltativa: `linear`, `hold`, `smooth`, `fast`) e `params` (`amplitude_deg`, `amplitude_mm`, `period_deg`, `phase_deg`, `return_ratio`, `ratio`).
* **`calibration_tests[]`:** `process` (`fdm`, `resin`, `laser`, `cnc`), `marker_style` (`embossed` / `notches`), `parameters[]` (`name` = nome di tolleranza globale, `series` ≥ 2 valori, `selected` = valore della serie o `null`), `applied_to_global`.
* Gli oggetti sono **chiusi**: un campo sconosciuto è un errore di schema.

Lo schema eseguibile è `packages/schema/src/automa.ts` (Zod); `packages/schema/generated/automa.schema.json` ne è la versione JSON Schema (draft 2020-12), usata anche dal backend.

---

## 4. Esempio completo (v0.6.0)

Piedistallo con manovella a sinistra. L'albero principale porta un pignone e, all'esterno del lato destro, un 4-bar che fa oscillare una gamba. Il pignone muove a rapporto 1/2 l'albero della camma, che alza la testa e la lascia ricadere per gravità attraverso un'apertura nel coperchio.

```json
{
  "schema_version": "0.6.0",
  "meta": {
    "name": "pedestal_head_and_leg",
    "created_at": "2026-12-03",
    "notes": "Camma con caduta a gravità su albero a 1/2, 4-bar esterno per la gamba"
  },
  "world": {
    "gravity": { "direction": [0.0, 0.0, -1.0], "magnitude_mm_s2": 9810.0 }
  },
  "mount": {
    "kind": "pedestal",
    "size": [180.0, 110.0, 70.0],
    "panels": { "thickness": 5.0, "finger_width": 12.0 },
    "safe_zone": { "min": [-80.0, -48.0, 5.0], "max": [80.0, 48.0, 65.0] },
    "forbidden_zones": [
      { "id": "battery_bay", "box": { "min": [40.0, -48.0, 5.0], "max": [80.0, -30.0, 25.0] } }
    ],
    "exit_ports": [
      {
        "id": "port_follower_rod",
        "mode": "boolean_subtract",
        "shape": "cylinder",
        "radius": 4.0,
        "length": 12.0,
        "position": [0.0, 14.0, 70.0],
        "axis": [0.0, 0.0, 1.0]
      },
      {
        "id": "port_shaft_right",
        "mode": "boolean_subtract",
        "shape": "cylinder",
        "radius": 5.0,
        "length": 12.0,
        "position": [90.0, -15.0, 20.0],
        "axis": [1.0, 0.0, 0.0]
      },
      {
        "id": "port_shaft_left",
        "mode": "boolean_subtract",
        "shape": "cylinder",
        "radius": 5.0,
        "length": 12.0,
        "position": [-90.0, -15.0, 20.0],
        "axis": [1.0, 0.0, 0.0]
      }
    ]
  },
  "timeline": {
    "master_shaft_id": "shaft_main",
    "base_step_deg": 2.0
  },
  "tolerances": {
    "global": {
      "running_clearance_radial": 0.20,
      "running_clearance_axial": 0.30,
      "sliding_clearance_radial": 0.15,
      "press_fit_radial": -0.10,
      "panel_slot_clearance": 0.12,
      "gear_backlash_circular": 0.15
    },
    "overrides": [
      { "target_id": "gear_main_to_cam", "joint_type": "gear_mesh", "gear_backlash_circular": 0.18 },
      { "target_id": "cam_head", "joint_type": "press_fit", "press_fit_radial": -0.05 }
    ]
  },
  "fasteners": {
    "printable_retainers": [
      { "id": "dflat_main", "target_shaft_id": "shaft_main", "kind": "d_shaft", "flat_depth": 0.8, "span": [-40.0, 100.0] },
      { "id": "circlip_main_right", "target_shaft_id": "shaft_main", "kind": "circlip", "axial_position": 78.0, "groove_width": 1.4, "groove_depth": 0.6 }
    ]
  },
  "calibration_tests": [
    {
      "id": "test_sheet_01",
      "process": "fdm",
      "marker_style": "embossed",
      "parameters": [
        { "name": "running_clearance_radial", "series": [0.10, 0.15, 0.20, 0.25, 0.30], "selected": 0.20 },
        { "name": "panel_slot_clearance", "series": [0.08, 0.10, 0.12, 0.14], "selected": 0.12 }
      ],
      "applied_to_global": true
    }
  ],
  "drives": [
    { "id": "drive_crank", "kind": "crank", "shaft_id": "shaft_main", "shaft_end": "min", "rpm": 12.0, "direction": "cw" }
  ],
  "shafts": [
    {
      "id": "shaft_main",
      "position": [0.0, -15.0, 20.0],
      "axis": [1.0, 0.0, 0.0],
      "span": [-100.0, 100.0],
      "diameter": 8.0,
      "material": "printed",
      "placement": "internal"
    },
    {
      "id": "shaft_cam",
      "position": [0.0, 12.0, 40.25],
      "axis": [1.0, 0.0, 0.0],
      "span": [-40.0, 20.0],
      "diameter": 4.0,
      "material": "steel_rod",
      "placement": "internal"
    }
  ],
  "transmissions": [
    {
      "id": "gear_main_to_cam",
      "kind": "spur_pair",
      "driver_shaft_id": "shaft_main",
      "driven_shaft_id": "shaft_cam",
      "axial_position": -30.0,
      "design_mode": "from_teeth",
      "module": 1.25,
      "teeth_driver": 18,
      "teeth_driven": 36,
      "profile_shift_driver": 0.0,
      "profile_shift_driven": 0.0,
      "pressure_angle_deg": 20.0,
      "face_width": 6.0
    }
  ],
  "mechanisms": [
    {
      "id": "cam_head",
      "kind": "radial_cam",
      "enabled": true,
      "placement": "internal",
      "shaft_id": "shaft_cam",
      "axial_position": 0.0,
      "u_axis": [0.0, 1.0, 0.0],
      "layer": 0,
      "base_radius": 12.0,
      "follower": {
        "motion": "translating",
        "contact": "roller",
        "roller_radius": 3.0,
        "offset": 2.0,
        "direction": [0.0, 1.0],
        "return": "gravity"
      },
      "phases": [
        { "from_deg": 0, "to_deg": 90, "law": "dwell", "to_lift": 0.0 },
        { "from_deg": 90, "to_deg": 180, "law": "cycloidal", "to_lift": 6.0 },
        { "from_deg": 180, "to_deg": 210, "law": "drop", "to_lift": 0.0 },
        { "from_deg": 210, "to_deg": 360, "law": "dwell", "to_lift": 0.0 }
      ]
    },
    {
      "id": "leg_4bar",
      "kind": "four_bar",
      "enabled": true,
      "placement": "external",
      "shaft_id": "shaft_main",
      "axial_position": 96.0,
      "u_axis": [0.0, 1.0, 0.0],
      "layer": 0,
      "crank": 10.0,
      "coupler": 40.0,
      "rocker": 30.0,
      "ground_pivot": [38.0, 0.0],
      "assembly_branch": "open",
      "coupler_point": { "along": 20.0, "normal": -12.0 },
      "phase_offset_deg": 0.0
    },
    {
      "id": "tail_wave",
      "kind": "multi_phase_wave",
      "enabled": false,
      "placement": "external",
      "shaft_id": "shaft_main",
      "axial_position": -60.0,
      "u_axis": [0.0, 1.0, 0.0],
      "stage": { "kind": "eccentric", "eccentricity": 4.0, "collar_radius": 9.0, "direction": [0.0, 1.0] },
      "segment_count": 4,
      "phase_step_deg": 45.0,
      "pitch": 8.0
    }
  ],
  "motions": [
    {
      "id": "head_lift",
      "target": { "mechanism_id": "cam_head", "member": "follower" },
      "kind": "translate",
      "keys": [
        { "theta_deg": 0, "value": 0.0 },
        { "theta_deg": 180, "value": 0.0, "law": "hold" },
        { "theta_deg": 360, "value": 6.0, "law": "smooth" },
        { "theta_deg": 420, "value": 0.0, "law": "fast" },
        { "theta_deg": 720, "value": 0.0, "law": "hold" }
      ]
    },
    {
      "id": "leg_swing",
      "target": { "mechanism_id": "leg_4bar", "member": "rocker" },
      "kind": "oscillate",
      "params": { "amplitude_deg": 43.0, "period_deg": 360.0 }
    }
  ],
  "parts": [
    {
      "id": "part_head",
      "placement": "external",
      "attach": { "mechanism_id": "cam_head", "member": "follower" },
      "joint_type": "fixed",
      "proxy": { "shape": "box", "size": [40.0, 36.0, 40.0], "anchor": "center", "offset": [45.0, 0.0, 0.0] },
      "imported_mesh": null,
      "fabrication": { "process": "fdm", "exports": ["stl", "blender"] },
      "blender": { "split": true, "locked_manual_edits": false }
    },
    {
      "id": "part_leg",
      "placement": "external",
      "attach": { "mechanism_id": "leg_4bar", "member": "coupler" },
      "joint_type": "fixed",
      "proxy": { "shape": "box", "size": [12.0, 50.0, 8.0], "anchor": "center", "offset": [0.0, 0.0, 12.0] },
      "imported_mesh": null,
      "fabrication": { "process": "fdm", "exports": ["stl", "step"] },
      "blender": { "split": false, "locked_manual_edits": false }
    },
    {
      "id": "part_pedestal_shell",
      "placement": "mount",
      "attach": { "mount": true },
      "joint_type": "fixed",
      "proxy": { "shape": "box", "size": [180.0, 110.0, 70.0], "anchor": "min_corner", "offset": [-90.0, -55.0, 0.0] },
      "imported_mesh": { "source_path": "", "scale_to_proxy": true },
      "fabrication": { "process": "laser_panels", "exports": ["dxf", "svg"] },
      "blender": { "split": false, "locked_manual_edits": false }
    }
  ],
  "simulation_overrides": {
    "pressure_angle_warn_deg": 30.0,
    "pressure_angle_critical_deg": 45.0,
    "transmission_angle_min_deg": 40.0,
    "gravity_margin": 0.5
  }
}
```

### 4.1 Valori derivati attesi (diventano test di regressione)

| Grandezza | Valore atteso | Verifica |
| --- | --- | --- |
| Interasse `gear_main_to_cam` | 1,25 × (18 + 36) / 2 = **33,75 mm** | distanza tra gli alberi: √(27² + 20,25²) = 33,75 ✓ |
| Rapporto e verso | **1/2**, verso invertito: `shaft_cam` gira `ccw` | — |
| Periodo macchina | **720°** di `θ` | la camma completa un giro ogni due giri della manovella |
| Ingombro ruota condotta (raggio di testa 23,75) | Y −11,75…35,75; Z 16,5…64,0 | dentro `safe_zone` ✓ |
| 4-bar: Grashof | 10 + 40 = 50 ≤ 30 + 38 = 68, membro più corto = manovella | **manovella-bilanciere** ✓ |
| 4-bar: escursione bilanciere | da ≈ 86,1° a ≈ 129,3° (≈ 43°) | coerente con `leg_swing` |
| 4-bar: angolo di trasmissione | min ≈ **44,4°**, max ≈ 85,3° | ≥ 40° ✓ |
| Camma: angolo di pressione in salita | max ≈ **17,7°** (offset nel verso favorevole) | < 30° ✓ |
| Camma: rullo nel punto più alto | Z ≈ 40,25 + 14,87 + 6 + 3 = 64,1 | dentro `safe_zone` ✓, l'asta prosegue in `port_follower_rod` |
| Gravità sulla caduta (6 mm in 30°) | accelerazione richiesta ≈ 54 mm/s² a 12 rpm | ≪ 0,5 g ✓; limite di distacco ≈ 161 rpm di manovella senza margine, ≈ 114 rpm con margine 0,5 |

---

## 5. Regole di validazione

1. **Strutturali (schema):** tipi, enum, campi obbligatori, `id` univoci, riferimenti esistenti, intervalli (`from_deg` < `to_deg`, fasi della camma contigue su 0–360°, `to_lift ≥ 0`, `dwell` con alzata costante anche nel raccordo `360° → 0°`, `drop`/`snap` in discesa `cam_phase_lift`, `pressure_angle_warn_deg ≤ pressure_angle_critical_deg`, `gear_backlash_circular ≥ 0`); `roller_radius` solo con `contact: "roller"` (`follower_unexpected_field`), `pivot` non nullo per cedente oscillante; vettori non nulli (assi, `direction` dei meccanismi e degli stadi, assi e normali dei proxy), `u_axis` perpendicolare all'albero, `rack_direction` perpendicolare all'albero del pignone (`rack_direction_not_perpendicular`), `segment_<n>` senza zeri iniziali (`segment_0`, `segment_1`, …). Composizione cinematica (v0.8): `shaft_driven_by_invalid` (membro non angolare), `shaft_multiple_inputs` (albero con drive e `driven_by`), `parent_attach_invalid` (meccanismo collegato a sé stesso), `parent_attach_axis_mismatch` (albero del figlio non parallelo all'asse della catena), `u_axis_not_perpendicular` (con `parent_attach`, `u_axis` con componente `z` non nulla), `crank_throw_out_of_span`, `crank_throw_overlap`, `retainer_in_crank_throw`.
2. **Grafo:** ogni albero è raggiunto da un solo drive (direttamente o tramite trasmissioni); niente cicli; ogni parte è collegata a supporto, albero o membro; nessun membro con grado di libertà residuo. Codici del core (`packages/core/src/graph.ts`): `shaft_not_driven`, `shaft_multiple_drives`, `shaft_not_driven_by_master` (la timeline ha un solo θ: tutti gli alberi devono dipendere dal drive dell'albero principale), `transmission_cycle`, `gear_axes_not_parallel`, `bevel_axes_not_perpendicular`, `bevel_axes_not_intersecting` (tolleranza 0,01 mm), `bevel_gear_at_apex`, `ratio_overflow` (rapporti oltre gli interi esatti), `kinematic_cycle` (ciclo nel DAG alberi + meccanismi + `driven_by` + `parent_attach`, ordinamento topologico di Kahn, v0.8); un albero `driven_by` con sorgente disattivata dà `shaft_not_driven`; avvisi `transmission_reversed` (il moto entra dall'albero condotto), `bevel_side_ambiguous`, `machine_period_too_long` (oltre `simulation.max_machine_period_deg` delle Impostazioni).
3. **Trasmissioni:** la distanza tra gli assi coincide con l'interasse calcolato (scarto < 0,01 mm); sottotaglio segnalato se i denti scendono sotto il limite senza spostamento di profilo; ricoprimento ≥ 1 (errore sotto: ingranamento discontinuo), consigliato ≥ 1,2 (avviso sotto). Con `from_center_distance` il sistema propone le combinazioni e salva solo quella scelta. Dettagli del core (`packages/core/src/gears/`, `transmissions.ts`):
   * dentiera di riferimento ISO 53 (addendum `1·m`, dedendum `1,25·m`); interasse di funzionamento da `inv αw = inv α + 2·tan α·(x₁+x₂)/(z₁+z₂)` e `a = a₀·cos α / cos αw`; teste accorciate di `k·m` con `k = (x₁+x₂) − (a − a₀)/m` per conservare il gioco al piede; spostamento minimo senza sottotaglio `x_min = 1 − z·sin²α/2`;
   * codici: `gear_center_distance_mismatch`, `gear_contact_ratio_insufficient` (ε < 1), `gear_tip_pointed`, `gear_profile_shift_invalid` (spostamenti così negativi che `inv αw ≤ 0`, oppure così estremi che una ruota ha raggio di piede ≤ 0, testa non oltre il piede o dentro il cerchio base), `gear_root_hits_shaft` (cerchio di piede ≤ raggio albero + 0,5 mm, M5), `bevel_apex_mismatch` (tallone della ruota motrice non a `m·z₂/2` dal vertice), `bevel_face_exceeds_cone` (fascia ≥ generatrice), `gear_backlash_invalid` (gioco circolare effettivo che, tolto per metà a ciascuna ruota, rende il dente appuntito già al piede o più largo del passo al piede); avvisi `gear_contact_ratio_low` (1 ≤ ε < 1,2), `gear_undercut`, `gear_tip_thin` (spessore in testa < 0,25·m), `gear_root_margin_thin` (parete piede–albero < 1,5 mm, M5), `bevel_face_too_wide` (fascia > 1/3 della generatrice);
   * conici: angoli primitivi `tan δ₁ = z₁/z₂`, generatrice `R = (m/2)·√(z₁²+z₂²)`; sottotaglio e ricoprimento sulle ruote virtuali di Tredgold `zv = z / cos δ`;
   * il gioco circolare della coppia è la tolleranza effettiva `gear_backlash_circular` (regola 8, con `joint_type: gear_mesh`, ≥ 0); il profilo del dente generato dal core toglie a ogni ruota lo spessore indicato; se così il dente si appuntisce prima della testa, i fianchi si chiudono in un vertice al raggio in cui si incontrano (contorno senza punti duplicati);
   * cremagliera (`rack_pinion`, M2): geometria ISO 53 del pignone (stessi codici di `spur_pair` su sottotaglio, spessore in testa, gioco e ricoprimento) e avviso `rack_travel_exceeds_length` se la corsa totale sul periodo macchina supera la corsa utile `rack_length − 2·c`, con margine di ingranamento per capo `c = √(max(0, r_a² − (d − m)²)) + π·m/2`.
4. **Meccanismi:** chiusura del 4-bar su tutto il periodo; angolo di trasmissione; angolo di pressione sulle corse spinte dalla camma; raggio di curvatura ≥ raggio del rullo; `snap` ammesso solo con `return` `gravity` o `spring_external`. Dettagli del core (`packages/core/src/mechanisms/`, `packages/core/src/cams/`), per i meccanismi attivi:
   * 4-bar: classificazione di Grashof (manovella-bilanciere, doppia manovella, doppio bilanciere, bilanciere-manovella, non Grashof); la manovella fa giri completi, quindi la distanza tra perno di manovella e `ground_pivot` spazia in `[|g − a|, g + a]` e deve restare in `[|b − c|, b + c]`; angolo di trasmissione `μ = acos((b² + c² − d²)/2bc)`, estremi con la manovella allineata al telaio;
   * camme radiali (`radial_cam`, M2): profilo 2D esatto e posa del cedente per tutte le 6 combinazioni `translating`/`oscillating` × `knife`/`roller`/`flat`; codici di errore `cam_offset_exceeds_base` (`|offset| ≥ R_base + R_roller`), `cam_follower_not_closing` (cedente oscillante non chiudibile o piatto oltre 90°), `cam_pressure_angle_critical` (angolo di pressione sulle corse spinte > `pressure_angle_critical_deg`), `cam_curvature_undercut` (raggio di curvatura convesso ≤ `roller_radius` per rullo, o profilo non convesso per piatto); avvisi `cam_pressure_angle_high` (> `pressure_angle_warn_deg`), `cam_flat_contact_outside_arm` (contatto piatto fuori da `arm_length`). Le fasi `snap` sono modellate come rampa di scarico rapido e non generano falsi errori di pressione o curvatura;
   * onde multi-fase (`multi_phase_wave`, M2): composizione di `segment_count` stadi planari uguali sfasati di `phase_step_deg` e spaziati assialmente di `pitch`; eredita le verifiche dello stadio (`four_bar`, `eccentric`, `scotch_yoke`) ed espone `segment_0 … segment_{N-1}`;
   * codici planari e moti: `four_bar_not_closing`, `four_bar_singular` (`|ground_pivot|` = manovella e biella = bilanciere: i perni coincidono e la posizione è indeterminata), `slider_crank_not_closing` (biella < manovella + |`guide_offset`|), `slotted_lever_singular` (perno della leva sul cerchio della manovella), `slotted_lever_too_short`, `motion_target_kind` (tipo di moto incompatibile con il membro), `motion_params_incomplete`; avvisi `four_bar_transmission_angle` (minimo sotto `transmission_angle_min_deg` o massimo sopra il supplementare; soglia da `simulation_overrides`, altrimenti dalle Impostazioni), `four_bar_change_point` (`s + l = p + q`), `eccentric_collar_too_small` (collare < eccentricità + raggio dell'albero), `motion_keys_coverage` (chiavi che non coprono `[0, periodo macchina]`), `motion_not_cyclic`, `motion_sampling_capped` (campionamento limitato a `MAX_MOTION_SAMPLES`);
   * camma radiale (`packages/core/src/cams/`): campionata su un giro del suo albero; l'angolo di pressione si misura solo sulle corse spinte dalla camma (alzata crescente nel verso di rotazione dell'albero, entrambe le corse con ritorno `positive`), escluse le fasi `snap`; il raggio di curvatura è quello della curva di passo (centro del rullo o punta del coltello) o del profilo per cedente piatto; soglie dell'angolo di pressione da `simulation_overrides`, altrimenti dalle Impostazioni;
   * codici delle camme: errori `cam_offset_exceeds_base` (|`offset`| ≥ raggio base + raggio del rullo: la guida non interseca la camma), `cam_follower_not_closing` (cedente oscillante che non raggiunge la camma o braccio oltre l'allineamento con il fulcro), `cam_pressure_angle_critical` (massimo sopra `pressure_angle_critical_deg`), `cam_curvature_undercut` (raggio di curvatura convesso ≤ raggio del rullo, oppure profilo non convesso o con cuspide per cedente piatto), `cam_positive_requires_roller` (ritorno `positive` / camma a canale senza cedente `roller`, M5); avvisi `cam_pressure_angle_high` (massimo sopra `pressure_angle_warn_deg`), `cam_flat_contact_outside_arm` (punto di contatto oltre la lunghezza del braccio di un cedente oscillante piatto);
   * ogni errore e avviso riferito a una posizione porta il `θ` in cui si verifica; il report riporta per ogni meccanismo l'escursione dei membri e per ogni moto lo scostamento massimo tra desiderato e ottenuto, con il suo `θ`.
5. **Gravità (`packages/core/src/gravity.ts`, M2):**
   * cedente traslante con ritorno `gravity`: componente utile `g_eff = −g · direction`; errore `gravity_return_impossible` se `g_eff ≤ 0`; sulle fasi non `snap` l'accelerazione verso il cerchio base (`−s''`) è confrontata con `g_eff` e `(1 − gravity_margin) · g_eff`, con report dell'`rpm` massimo ammesso (senza e con margine): `warning` `gravity_follower_liftoff` se supera `(1 − gravity_margin) · g_eff`, `error` `gravity_follower_liftoff` se supera `g_eff` (distacco fisico);
   * cedente oscillante con ritorno `gravity`: modello conservativo a massa puntiforme all'estremità del braccio (`L · (−β'') ≤ (1 − gravity_margin) · g_tang`), errore `gravity_return_impossible` (con il `θ` del minimo e `rpm` massimo 0) se `g_tang ≤ 0` in un punto qualsiasi del giro, fasi `snap` comprese: la gravità apre il braccio allontanandolo dalla camma e il cedente si stacca anche da fermo; altrimenti `gravity_follower_liftoff` (`warning` / `error`) come per il traslante; se la geometria del cedente non si chiude la verifica è saltata (vale `cam_follower_not_closing`);
   * parti non vincolate: avviso `unconstrained_part` per parti con `joint_type` `running_fit` o `sliding_fit`, oppure collegate a un meccanismo disattivato (`enabled: false`).
6. **Volumi (`packages/core/src/collisions/`, M4):** verifica su inviluppi semplificati 3D (OBB e cilindri orientati; parti collocate tramite `partWorldFrame` D017; ingranaggi = cilindro di testa con coppie in presa escluse tra loro) campionati in modo adattivo sul periodo macchina a partire da `timeline.base_step_deg` (infittimento dove lo spostamento supera `2,5 mm` o sulle fasi `drop`/`snap` delle camme, tetto `MAX_COLLISION_SAMPLES = 7200` con avviso `collision_sampling_capped`):
   * `safe_zone_violation`: componente con `placement: "internal"` che esce da `safe_zone` (salvo bracci di meccanismi interni che attraversano le pareti esclusivamente dentro un `exit_port`); parti con `placement: "mount"` escluse;
   * `forbidden_zone_violation`: qualsiasi componente non-`mount` che interseca una `forbidden_zones[i].box`;
   * `mount_collision`: componente con `placement: "external"` che urta il guscio del supporto (`mountBox \ safe_zone`) senza attraversare un `exit_port` oppure resta intrappolato dentro il supporto; la penetrazione è la profondità dentro `mountBox`;
   * `exit_port_violation`: asta/albero/membro che attraversa una parete del supporto fuori dal corridoio di un `exit_port`; la penetrazione è la sporgenza (mm) fuori dal corridoio;
   * verifica dei corridoi: la porzione dell'inviluppo dentro lo **strato di materiale** della parete (spesso `mount.panels.thickness` sul lato esterno se i pannelli sono definiti, altrimenti l'intera lastra `mountBox \ safe_zone`) è calcolata esattamente (intersezione di poliedri convessi; i cilindri sono approssimati per eccesso con un prisma circoscritto a 32 lati) e deve stare tutta in un unico `exit_port` (tolleranza `0,05 mm`); l'intercapedine tra pannello e `safe_zone` è vuota e non richiede corridoi;
   * per ogni evento il report riporta `theta_deg` (picco di penetrazione) e la finestra `first_theta_deg`…`last_theta_deg`: l'arco più stretto del periodo macchina, letto in modo circolare, che contiene tutti i campioni in violazione (`first_theta_deg > last_theta_deg` se attraversa `θ = 0`); per `part_collision` riporta anche `other_id` e `other_path` del secondo corpo (`null` per le altre violazioni), così la PWA evidenzia entrambi i corpi;
   * `part_collision`: interferenza tra due inviluppi distinti. Si escludono solo i corpi collegati direttamente: pezzi dello stesso corpo rigido (membro e suo punto di biella, parte e membro a cui è fissata), corpi che condividono un perno o un contatto (membri adiacenti, camma e cedente), coppia di ingranaggi in presa, albero e ciò che vi è calettato, parti sullo stesso `attach`. Membri non adiacenti dello stesso meccanismo (es. manovella e bilanciere), stadi diversi di una `multi_phase_wave` e una parte sulla ruota motrice rispetto alla condotta vengono controllati;
   * convenzione *manovella a sbalzo*: il modello planare non dice se l'albero prosegue oltre il piano del meccanismo, perciò i membri di un meccanismo (e le parti fissate a essi) non si controllano contro l'albero che lo aziona; restano controllati contro tutti gli altri alberi;
   * le parti con `placement: "mount"` rappresentano il supporto stesso e non entrano nei controlli di coppia né di `forbidden_zones`: l'urto con il supporto è verificato tramite guscio ed `exit_ports`.
7. **Raccordi:** `d_shaft` e `circlip` solo su alberi con `material: "printed"`.
8. **Tolleranze:** valore effettivo = override per `target_id` (+ `joint_type`) se presente, altrimenti globale.

Le regole 1 e 7 sono in `packages/schema` (`rules.ts`); le altre nel core (`analyzeProject` in `packages/core`), che le aggiunge alle prime. Ogni problema ha una gravità (`error` o `warning`): solo gli errori rendono il progetto non valido. `pnpm validate` usa il core e supporta `--report [file]` per esportare `automa.report.json`; una destinazione che termina con `.automa.json` o coincide con un file di ingresso è rifiutata (exit 2), così un progetto non viene mai sovrascritto.

Il risultato della validazione (stato, riepilogo, allarmi con angolo `θ` critico e valori derivati) è un **report calcolato** (`report_version: 1`, `buildReportJson`), mostrato nella PWA ed esportabile come `automa.report.json`; non fa parte di `automa.json`.

---

## 6. Versioni e migrazioni

* `schema_version` segue semver: cambi incompatibili → nuova minor finché si è in `0.x`.
* Ogni cambio di versione ha una migrazione `vN → vN+1` registrata in `packages/schema/src/migrations/index.ts`, con test che migrano i fixture della versione precedente. `pnpm validate` e il caricamento nella PWA applicano le migrazioni prima di validare.
* **Migrazione `0.5.0 → 0.6.0`:** prima migrazione reale; sui `radial_cam` rimuove `roller_radius` se `contact ≠ "roller"`, pulisce i campi estranei alla variante `motion` di `follower` (`translating` / `oscillating`) e aggiunge `assembly_branch: "open"` sui cedenti oscillanti privi del campo.
* **Migrazione `0.6.0 → 0.7.0`:** aggiunge `parts[].blender.role` dedotto dall'euristica M8 (`shell` se `placement: "mount"`, `blender.split` o export `blender`, altrimenti `mechanical`).
* **Migrazione `0.7.0 → 0.8.0`:** nessuna trasformazione: i nuovi campi (`shafts[].driven_by`, `shafts[].crank_throws`, `mechanisms[].parent_attach`, `mechanisms[].parent_offset`) sono tutti facoltativi.
* **Nessuna migrazione `0.4.0 → 0.5.0` (D016):** non esistono progetti 0.4. Per memoria, le differenze erano: `drives[].position` rimosso (il drive è sull'albero); `ratio` e `center_distance_mm` rimossi (derivati); `collision.status` rimosso; `gear_backlash_radial` → `gear_backlash_circular`; `overrides` da mappa a lista; enum `*_or_*` sostituiti; `calibration_tests` per parametro; ingranaggi spostati da `mechanisms` a `transmissions`.

---

## 7. File collegati

| File | Contenuto | In git |
| --- | --- | --- |
| `automa.json` | progetto | sì |
| `automa.patch.json` | proposta di modifica da Blender (futuro, D009) | temporaneo |
| `automa.report.json` | report di validazione | no |
| `settings.json` | impostazioni utente esportate (stile viewport, colori, soglie predefinite) | facoltativo |
