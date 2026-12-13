# decisions.md — Registro delle Decisioni (ADR leggeri)

Ogni decisione ha un numero stabile. Le decisioni si **sostituiscono** (stato `superata da DNNN`), non si cancellano. Gli agenti AI devono consultare questo file prima di proporre cambi architetturali.

| ID | Stato | Data |
| --- | --- | --- |
| D001–D013 | accettate | 2026-12-03 |
| D014 | accettata | 2026-12-10 |
| D015–D016 | accettate | 2026-12-03 |
| D017 | accettata | 2026-12-07 |
| D018 | accettata | 2026-12-12 |
| D019 | accettata | 2026-12-13 |

---

### D001 — Strumento personale
Il sistema è uno strumento **personale** (un solo utente, un solo laboratorio). Niente account, multiutenza, licensing commerciale o installer: UX curata ma senza onboarding.

### D002 — Analisi prima, sintesi semplificata subito dopo
L'MVP parte dall'**analisi cinematica** (l'utente imposta i parametri, il sistema mostra il moto). Lo schema introduce però fin da subito i **moti desiderati** (`motions`), così l'analisi mostra lo scarto rispetto al moto voluto e la **sintesi semplificata "motion-first"** (l'utente descrive il moto, il sistema propone il meccanismo più semplice) arriva come milestone dedicata (M6) subito dopo la fabbricazione (M5): prima si stampa, poi si automatizza.

### D003 — Non solo 4-bar: catalogo di meccanismi a 1 grado di libertà
Il quadrilatero non è obbligatorio. Il catalogo MVP comprende, dal più semplice al più complesso: manovella diretta (rotazione), eccentrico, glifo di Scott (*scotch yoke*), biella-manovella, glifo oscillante (manovella + leva asolata), quadrilatero articolato, camma radiale, onda multi-fase (composizione di stadi). Esclusi per ora (→ `futures_ideas.md`): croce di Malta, cricchetto/arpionismo, leveraggi a 6+ membri (Jansen, Klann).

### D004 — Set di ingranaggi MVP
Inclusi: **cilindrici a denti diritti esterni** (con spostamento di profilo per pochi denti), **pignone-cremagliera**, **conici a denti diritti a 90°**. Esclusi per ora: elicoidali, a spina di pesce, vite senza fine, interni/planetari, corona-pignone (*crown/face gear*), cinghie/pulegge, ruote non circolari (→ `futures_ideas.md`).

### D005 — Camme: tutti i cedenti classici
Cedente **traslante** o **oscillante (a leva)**, contatto **a coltello**, **a rullo** o **piatto**. Ritorno del cedente: `gravity`, `spring_external` (elastico/molla montati dall'utente, non simulati) o `positive` (camma a canale / desmodromica).

### D006 — Gravità sì, motore fisico no (per ora)
La gravità è un dato del progetto (`world.gravity`, dipende da piedistallo o parete). Il core resta **cinematico e deterministico**: posizione = funzione dell'angolo dell'albero, quindi scrub avanti/indietro esatto e test riproducibili. La gravità entra con **verifiche quasi-statiche analitiche**: distacco del cedente (accelerazione richiesta in discesa > g), ritorno impossibile per orientamento, parti libere senza vincolo. Un motore fisico (Box2D, Rapier 2D/3D) **non** guida la simulazione: rende instabili giunti e contatti di camme/ingranaggi, non permette lo scrub all'indietro e introduce deriva numerica. Resta un'idea futura come *anteprima fisica* separata e opzionale (→ `futures_ideas.md`).

### D007 — Stack: PWA TypeScript + Three.js, backend Python locale
Frontend PWA in TypeScript con Three.js; backend locale Python per i solidi B-Rep (STEP) e il bridge Blender. `build123d`/`OCP.wasm` nel browser esce dall'MVP (→ `futures_ideas.md`). Dettaglio in `architecture.md` §2.

### D008 — Il core TypeScript è l'unica fonte della geometria 2D
Profili di ingranaggi, camme e link sono calcolati **solo** nel core TS. Il backend riceve una rappresentazione intermedia di fabbricazione (profili + operazioni: estrusione, fori, piatti a D, gole) e costruisce i solidi. Evita due implementazioni divergenti della stessa matematica.

### D009 — Blender: unidirezionale nell'MVP, bidirezionale tramite proposte di modifica
MVP: `automa.json` → Blender, con report d'impatto. Futuro: Blender produce un file di **proposta** (`automa.patch.json`, JSON Patch RFC 6902) che la web app importa, valida e mostra come diff da accettare. Blender non scrive mai direttamente `automa.json`. Analisi in `architecture.md` §6.

### D010 — Linee nascoste: semitrasparenti tratteggiate di default, configurabili
Default: spigoli nascosti tratteggiati e semitrasparenti. Alternative in **Impostazioni**: nascoste, tratteggiate opache, visibili piene. Le Impostazioni raccolgono anche colori, spessori, preferenze varie.

### D011 — Git con feature in worktree
Repository git, `main` sempre verde, ogni feature in un **git worktree** dedicato. Flusso in `development.md`.

### D012 — Automazione AI come requisito
Il repository fornisce all'AI istruzioni, comandi, permessi, skill di progetto, test e strumenti di verifica visiva per lavorare in autonomia il più possibile. Dettaglio in `development.md` §5.

### D013 — Remote GitHub e CI
Remote `origin`: `git@github.com:lollotek/digital-automata.git`. Le feature arrivano su `main` tramite PR dal branch del worktree; GitHub Actions ripete `pnpm check` e i test E2E su ogni PR. Nessun merge con CI rossa.

### D014 — Forma / Sculta come adapter di fabbricazione opzionale (accettata dopo spike M5b)
[Forma](https://github.com/wrong-nebula/forma) — rinominato su npm e GitHub in **Sculta** ([`sculta-3d`](https://www.npmjs.com/package/sculta-3d), `0.4.6`, kernel mesh in Rust, GPL-3.0-or-later) — **non** sostituisce `manifold-3d` né il backend `build123d`: resta un **adapter opzionale** dietro lo stesso `FabricationIR` (`@da/fabrication/forma`, caricato on-demand senza appesantire il bundle base della PWA). La geometria dei componenti meccanici resta esclusivamente nel core TS (D008).

**Esito dello spike M5b (`packages/fabrication/test/forma-spike.test.ts`):**
- **Tenuta stagna e fedeltà al profilo:** 100% watertight (`non_manifold_edges = 0`, `boundary_edges = 0`) su coppia di ingranaggi evolventi, camma standard, camma positiva a canale, provino `embossed` (`text3d`) e guscio `bevel` + `shell`; scostamento dal profilo 2D ≤ `0,0001 mm` e volume identico a `manifold-3d` (`0,000%` di scarto sulle parti da profilo).
- **Prestazioni:** `manifold-3d` è nettamente più veloce sulle parti meccaniche da profilo 2D (ordine di grandezza `~3×–10×` a seconda del numero di vertici/operazioni), quindi resta il kernel primario per lo STL. Forma/Sculta eccelle su operazioni assenti in `manifold-3d`: guscio `bevel` + `shell` (pochi millisecondi), testo `text3d` leggibile, export **`.3mf`** valido (`unit="millimeter"`), anteprime PNG zero-GPU (`~14 KB`) e blueprint SVG.
- **Peso WASM:** `sculta.wasm` pesa `1.273 KB` raw (`521 KB` gzip) contro `530 KB` raw (`202 KB` gzip) di `manifold.wasm` (~`2,6×`): confermato il caricamento opzionale on-demand tramite subpath dedicato `@da/fabrication/forma`.
- **Licenza:** `GPL-3.0-or-later`, compatibile con l'uso personale (D001); se il tool venisse mai distribuito includendo `sculta-3d`, andrebbe distribuito sotto GPL-3.0 (oppure escluso il subpath opzionale).

### D015 — Merge delle PR solo su ok esplicito dell'utente
Gli agenti AI possono aprire PR, correggere la CI e preparare il merge, ma eseguono `gh pr merge` **solo** dopo un ok esplicito dell'utente nella conversazione, dato per quella PR. Un ok non vale per le PR successive. In `.claude/settings.json` `git push` e `gh pr merge` sono in lista `ask`.

### D016 — Nessuna migrazione 0.4 → 0.5; solo il framework di migrazione
Non esistono progetti reali in formato 0.4, quindi la migrazione `0.4 → 0.5` prevista in M0 non si scrive. `packages/schema` fornisce il framework (`migrate()` con registro di passi `from → to`, rilevamento di cicli e versioni sconosciute, test). La prima migrazione reale nascerà con il primo cambio di schema dopo la 0.5.0 (regola 4 di `AGENTS.md`).

### D017 — Grafo a un livello nell'MVP, contratto di posa 3D unico nel core
Nell'MVP il grafo cinematico resta a un solo livello (`drive → alberi a rotazione continua → meccanismi fissi al telaio → parti`), rimandando alberi oscillanti e catene cinematiche (`parent_attach`) al post-MVP (`futures_ideas.md` §4.1) per chiudere prima il ciclo fino a fabbricazione e Blender (M3–M8). Per evitare riscritture trasversali quando la composizione cinematica verrà introdotta, M3–M8 rispettano tre vincoli:

1. **Unica API di posa 3D nel core (dalla M3):** `packages/core` espone una funzione unica che, dato un qualsiasi `attach` (`{ mount }`, `{ shaft_id }`, `{ mechanism_id, member }`, `{ transmission_id, member }`) e l'angolo `θ`, restituisce il frame rigido 3D nello spazio mondo (`origin`, assi locali `u', v', w'`). Viewport 3D (M3), collisioni (M4), IR di fabbricazione (M5) e bridge Blender (M8) consumano **solo** questa interfaccia per collocare le parti, senza dipendere dalle strutture interne dei singoli solutori (`pose`, `camPose`, `wavePose`, `racks`) né assumere che ogni meccanismo viva su un `PlaneFrame` fisso.
2. **`shaft_id` come primo caso d'ingresso:** i nomi dei campi di collegamento (`shaft_id`, `attach`) restano stabili come caso base di un futuro ingresso generalizzato (albero oscillante o membro padre), così la migrazione di schema sarà lineare.
3. **Periodo macchina disaccoppiato dalla rotazione costante:** il calcolo del periodo (`360° × mcm(q)` sui rapporti razionali) si applica agli alberi a rotazione continua; eventuali alberi oscillanti o derivati futuri non devono essere costretti a un `ratio` costante ma ereditano il periodo dall'elemento che li pilota.

### D018 — Versionamento del manifest Blender e contratto `automa.patch.json` (M9)
Il bridge bidirezionale con Blender (**D009**) usa due contratti versionati indipendenti dallo schema di `automa.json`:
1. **`blender_manifest_version`:** intero monotono (`1` in M8: solo pose a `θ = 0` e driver `shaft_rotation`; `2` in M9: aggiunta di `animation` campionata `sampled_frames` per tutti i membri/parti mobili, `json_pointer_base` sui controlli e ruolo esplicito `parts[].blender.role`). L'addon Blender e il backend dichiarano le versioni supportate e rifiutano esplicitamente versioni sconosciute.
2. **`automa.patch.json` (`patch_version: 1`):** envelope JSON contenente metadati di tracciabilità (`project_name`, `base_schema_version`, `base_manifest_version`, `generated_at`, `source: "blender_bridge"`) e un elenco `operations[]` di operazioni **JSON Patch RFC 6902** (`op`, `path`, `value`) arricchite con `id`, `old_value`, `control_id`, `category` e `summary`. Il core (`packages/core/src/patch.ts`) accetta anche array RFC 6902 grezzi e applica una **allowlist** restrittiva dei JSON Pointer ammessi (`mount.safe_zone`, `mount.forbidden_zones`, `mount.exit_ports`, `shafts[].position|axis`, `mechanisms[].ground_pivot|lever_pivot|follower.pivot`, `parts[].proxy.offset`, `parts[].blender.*`, aggiunta di nuove `parts`). Blender non scrive mai `automa.json` direttamente.

### D019 — Composizione cinematica DAG, alberi oscillanti, gerarchia mobile e alberi a gomiti (M10)
Estende **D017** oltre l'MVP mantenendo il core 100% deterministico (`f(θ)`, **D006**), un'unica geometria nel core TS (**D008**) e l'API unica di posa 3D di `pose3d.ts` (D017/D018):

1. **Grafo cinematico DAG (schema `0.8.0`):** `shafts[].driven_by` introduce alberi oscillanti pilotati da un membro angolare di un meccanismo (che azionano anche `rack_pinion` alternati e trasmissioni a valle); `mechanisms[].parent_attach` / `parent_offset` montano un meccanismo sul frame mobile di un membro padre (meccanismo o cremagliera). L'ordinamento topologico di Kahn verifica l'assenza di cicli (`kinematic_cycle`); il periodo macchina resta calcolato sui soli alberi continui (D017 punto 3).
2. **Semantica assoluta di `parent_attach`:** gli alberi restano oggetti del mondo (posizione, asse e `span` veri). Il piano del figlio è portato dal padre (`u_axis` espresso nel piano `[u, v]` del frame padre, asse del piano = `w` del padre) e ruota con lui di `β(θ)`; l'ingresso locale del figlio vale `φ = s · α(θ) + phase_offset_deg − β(θ)`, con `α` l'angolo dell'albero e `s = ±1` il suo verso rispetto all'asse della catena. Una manovella figlia coassiale al perno del padre segue così l'albero 1:1. L'albero del figlio deve essere parallelo all'asse della catena (`parent_attach_axis_mismatch`, errore) e il centro del piano del figlio deve restare sull'asse dell'albero e dentro il suo `span` lungo tutto il ciclo (`parent_attach_off_shaft`, avviso). Un albero oscillante pilotato da un membro di un figlio riceve l'angolo del membro nel sistema mondo.
3. **Alberi a gomiti (`shafts[].crank_throws`, IR `ir_version: 3`):** decomposti in perni di banco, guance e perni di manovella in collisioni, viewport 3D, STL (`manifold-3d`) e STEP (`build123d` tramite `crank_params`), con dima 2D di piegatura per tondini metallici.
4. **Blender:** gli organi solidali ad alberi oscillanti e ai meccanismi figli non hanno un driver lineare `shaft_rotation` ma una posa campionata (`sampled_frames`, D018) sul periodo macchina.
