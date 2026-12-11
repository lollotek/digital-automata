# futures_ideas.md — Idee Future e Sperimentazioni (v0.5)

## 1. Scopo

Funzionalità **escluse dall'MVP** (`spec.md` / `roadmap.md` v0.5), tracciate per non perderle. Ogni voce indica la decisione da cui deriva l'esclusione (`decisions.md`) e, se nota, la condizione per riprenderla. La §10 raccoglie invece le note non bloccanti emerse dalle revisioni delle PR (debito tecnico), da riprendere quando si torna sul codice interessato.

---

## 2. Round-trip bidirezionale con Blender (D009)

* Oggetti di controllo in Blender (assi, perni, proxy, aperture) bloccati di default.
* L'addon confronta lo stato con il manifest e produce `automa.patch.json` (JSON Patch RFC 6902) con le sole modifiche ammesse.
* La PWA valida la patch (schema, cinematica, collisioni) e mostra un diff da accettare in tutto o in parte.
* Trasporto prima su file, poi **WebSocket locale** tramite il backend per aggiornamenti in tempo reale di driver e posizioni nella viewport di Blender.
* **Si riprende quando:** il bridge unidirezionale (M8) è stabile.

## 3. Ingranaggi e trasmissioni esclusi (D004)

* Elicoidali e a spina di pesce.
* Vite senza fine e ruota elicoidale (rinvii a 90° con forte riduzione, irreversibili).
* Ingranaggi interni e planetari compatti stampabili.
* Corona-pignone (*crown/face gear*) come alternativa ai conici.
* Cinghie, pulegge e catene; pulegge a rapporto variabile.
* Ruote non circolari (rapporto variabile nel ciclo) e cremagliere curve.

## 4. Meccanismi esclusi (D003)

* **Intermittenti:** croce di Malta (Geneva), cricchetto/arpionismo, ruote a denti parziali, frizioni/slittamenti (es. disaccoppiamento movimenti in stile Furby).
* **Leveraggi a 6+ membri:** Jansen, Klann, Watt/Stephenson per camminate più realistiche.
* **Cinematica spaziale:** giunti sferici e cardanici, bielle inclinate su più assi.
* **Camme assiali/cilindriche** e camme a canale complesse (il doppio contorno 2D per `radial_cam` con `return: "positive"` entra invece già in M5).
* **Tiranti flessibili (*pull-cables*):** trasmissione del moto a distanza tramite cavi/fili in guaina (es. automata da parete tipo Bliss Kolb).

### 4.1 Composizione cinematica e alberi oscillanti (retrospettiva M2, D017)

Nell'MVP il grafo cinematico resta a un solo livello (`drive → alberi a rotazione continua → meccanismi fissi al telaio → parti`) per completare rapidamente il ciclo fino a fabbricazione e Blender (M3–M8), protetto dai vincoli di compatibilità di **D017** (API unica di posa 3D nel core). Per coprire in modo pieno i riferimenti di `spec.md` §4.1 servirà estendere il grafo con:

* **Alberi a gomiti (`crankshaft` / filo metallico piegato):** albero sagomato con manovelle integrate a sbalzo (come negli automata in filo metallico o legno), che elimina il tondino passante centrale dove si trovano bielle o glifi di Scott.
* **Alberi oscillanti (`shaft` pilotato da un membro rotante):** consente sia di azionare `rack_pinion` con moto alternato avanti/indietro, sia di comandare più bracci o leve solidali allo stesso asse a partire da una camma o un 4-bar.
* **Catene di meccanismi e gerarchia mobile (`parent_attach`):** meccanismi montati sul frame mobile di un altro membro (es. gambe multi-giunto a 3 camme come il Brachiosauro, spina dorsale articolata in serie tipo LEGO FORMA, rinvii `camma → leva → leveraggio`).
* **Si riprende quando:** l'MVP è chiuso almeno fino a M5 (fabbricazione verificata fisicamente) e il modello 3D/collisioni (M3–M4) è stabile.

## 5. Dinamica, molle e anteprima fisica (D006)

* **Molle ed elastici:** punti di ancoraggio, stima della forza di richiamo necessaria per evitare il distacco del cedente a un dato rpm, precarico.
* **Coppia sulla manovella:** stima quasi-statica lungo il ciclo (con masse e gravità) per dimensionare il motore e individuare punti duri.
* **Anteprima fisica opzionale:** Rapier 2D/3D (WASM) in una vista separata per rimbalzi, cadute libere e oggetti appoggiati, alimentata dal core senza retroazione sul progetto.

## 6. CAD nel browser (D007)

* `build123d` / `OCP.wasm` (Pyodide) o `replicad` / `opencascade.js` per generare STEP senza backend.
* **Si riprende quando:** i bundle e i tempi di avvio diventano accettabili, misurati con un benchmark su una coppia di ingranaggi e una camma.

## 7. Sintesi avanzata (D002)

* Atlante delle curve di biella e ricerca per somiglianza.
* Sintesi a più posizioni (Burmester) e ottimizzazione multi-obiettivo (ingombro, angolo di trasmissione, scarto).
* Sintesi di catene di meccanismi (es. camma che comanda un 4-bar).

## 8. Moti da riferimento esterno

* **Animazione a scheletro in Blender:** estrazione con `bpy` di angoli e coordinate lungo i frame, ciclicizzazione su 0–360°, conversione in `motions`.
* **Mocap da telefono:** FreeMoCap o addon di pose estimation; isolamento di 1–2 giunti chiave, filtro del rumore, poi stesso flusso verso `motions` e sintesi.

## 9. Fabbricazione avanzata (oltre M5)

* **Testo vettoriale completo:** font a tratti con lettere e simboli per marcare in rilievo o inciso i pezzi stampati e le dime (oggi in STL solo cifre `0–9`, `.` e `-` a 7 segmenti; le etichette con lettere restano su SVG/DXF).
* **Nesting automatico** dei fogli SVG/DXF per laser (rotazioni, area del foglio configurabile) al posto dell'impaginazione a scaffali a larghezza fissa.
* **Esportazione 3MF** con più corpi, materiali e orientamento di stampa suggerito per ciascun pezzo.
* **Si riprende quando:** la fabbricazione M5 è verificata fisicamente e il flusso di export è stabile.

## 10. Note di revisione e debito tecnico

Osservazioni non bloccanti emerse dalla revisione delle PR: non impediscono il merge, ma vanno riprese quando si torna sul codice interessato.

### 10.0b Bridge Blender unidirezionale (M8, PR #33)

* **Unificazione delle pose 3D nel core (estensione D017):** `packages/fabrication/src/blender.ts` ricalcola le pose dei membri con `solvePlanar`, `mechanismPlane`, `spurPairPlane` e `bevelLayout`, duplicando parte della logica di `apps/web/src/viewport/scene3d.ts`. Estendere `packages/core/src/pose3d.ts` per esporre anche le pose 3D di corpo camma, ruote cilindriche/coniche, cremagliere e stadi delle onde, condividendo un'unica implementazione tra viewport e Blender (con test di parità tra le due viste).
* **Animazione completa in Blender (pose campionate / bake):** lo slider `theta_deg` anima solo gli oggetti con driver `shaft_rotation` (alberi, ingranaggi, camme, manovelle/dischi); bielle, bilancieri, gioghi, cremagliere e parti attaccate a membri restano a `θ = 0`. In futuro esportare curve/keyframe campionati sul periodo macchina oppure un driver tabellare.
* **Ruolo `shell` esplicito nello schema:** oggi `role: "shell"` è derivato con un'euristica (`placement === "mount" || blender.split || exports.includes("blender")`). Alla prossima migrazione di schema aggiungere un campo esplicito `parts[].blender.role`.
* **Offset dei proxy e documento originale nel pacchetto:** unificare gli offset dei proxy tra parti con e senza IR (incluso `plane`) e valutare se includere nel pacchetto `.zip` il JSON originale oltre al documento migrato `report.data`.
* **Gestione errori OpenCascade nel backend:** estendere la gestione errori oltre `ValueError`/`RuntimeError` (già tracciato in M7) e formalizzare il versionamento di `blender_manifest_version` in `docs/decisions.md` quando si introdurrà la versione 2 (fase bidirezionale D009).
* **Si riprende quando:** si affronta il round-trip bidirezionale con Blender (D009) o si estende `pose3d.ts` nel core.

### 10.0a Profilo dei conici dal core e contratto IR v2 (M7, PR #32)

* **Peso e manutenzione dei golden IR:** `backend/tests/golden/ir/` contiene l'IR completo di tutti i fixture (~650 KB di JSON). La garanzia sul contratto TS ↔ Pydantic è forte, ma qualunque modifica a `@da/fabrication` (anche pannelli, camme o risoluzioni non legate ai conici) fa fallire `ir-golden.test.ts` finché non si rigenerano gli snapshot con `pnpm --filter @da/fabrication exec vitest run test/ir-golden.test.ts -u`. Se i diff diventassero rumorosi, tenere i golden completi solo su un sottoinsieme rappresentativo di fixture oppure generarli a runtime in CI (job Node prima di `pytest`).
* **Risoluzione del profilo nel `params_hash` dei conici:** oggi `stableParamsHash({ t, role, backlash, boreDiam, dFlat })` è deterministico perché `bevelHeelProfile3D` usa `flankPoints` e `arcPoints` fissi. Se la risoluzione del profilo diventasse configurabile (es. dalle Impostazioni), aggiungerla ai campi dell'hash, soprattutto in vista del report d'impatto di M8.
* **Si riprende quando:** si modifica l'IR di `packages/fabrication` o si rende configurabile la risoluzione dei profili.

### 10.0 Sintesi motion-first (M6, PR #30)

* **Posizionamento dell'albero secondario:** con una riduzione automatica l'albero nuovo viene messo a interasse esatto lungo l'asse `u` dell'albero motore, senza considerare `safe_zone`, `exit_ports` e le altre parti (il candidato riporta l'avviso `synthesis_new_shaft_placement`). Cercare una posizione libera (rotazione attorno all'albero motore, verifica con il motore collisioni) prima di proporla.
* **Alberi esistenti per `rotate`:** `synthesizeRotation` non controlla se un albero del progetto ha già il rapporto richiesto (es. `rotate 0,5` su `pedestal_head_and_leg` crea un albero nuovo invece di proporre una `crank_direct` su `shaft_cam`), a differenza di `resolveEffectiveRatio` per i moti scalari.
* **Manovella d'uscita della `spur_pair`:** la `crank_direct` creata sull'albero condotto ha sempre `placement: "external"`, anche su un albero interno (genera `mount_collision`); ereditare la collocazione dall'albero o dal contesto.
* **Periodo macchina che cambia:** un albero a `1/3` porta il periodo macchina a `2160°` e i moti esistenti con chiavi su `720°` danno `motion_keys_coverage`; analogamente un moto nuovo da `360°` in una macchina da `720°`. Il dialog dovrebbe avvisare prima dell'inserimento ed eventualmente estendere le chiavi ciclicamente sul nuovo periodo.
* **Opzioni del dialog con un moto esistente:** scegliendo un moto del progetto, albero, ritorno della camma e interasse impostati nel dialog vengono ignorati, perché `synthesizeFromProjectMotion` non accetta un contesto; passare un `SynthesisContext` parziale o nascondere i controlli.
* **Rapporto reale della riduzione nelle metriche:** i candidati con riduzione sono valutati col rapporto esatto `360 / periodo`, non con quello degli ingranaggi trovati (tolleranza fino al `2%`); usare `suggestedReduction.ratio` nel campionamento.
* **Offset delle chiavi di traslazione:** camme e leveraggi partono dalla posizione di riposo (`0`), quindi chiavi `translate` con valori assoluti diversi da zero (es. `10…16 mm`) hanno uno scarto costante pari all'offset (oggi segnalato da una nota). Valutare un offset del cedente/guida nello schema o un confronto relativo dei moti.
* **Parti collegate al meccanismo sostituito:** quando la sintesi sostituisce il bersaglio di un moto, il vecchio meccanismo viene disabilitato ma le `parts` collegate ai suoi membri restano su di esso; proporre il ricollegamento al membro d'uscita del nuovo meccanismo.
* **Si riprende quando:** si torna su `packages/core/src/synthesis/` o sul dialog **Sintesi** (`apps/web/src/synthesis/`).

### 10.1 Spike M5b — adapter Forma / Sculta (PR #28, D014)

* **Testo in rilievo dei provini:** Forma usa `text3d` (centrato in XY) al posto delle cifre vettoriali a 7 segmenti di M5a, quindi il tratto minimo di `0,8 mm` non è garantito; verificare la leggibilità in stampa prima di usare Forma sui provini.
* **Benchmark in `pnpm check`:** i test dello spike restano rapidi e silenziosi (log solo con `FORMA_BENCH_LOG=1`), ma se dovessero crescere in tempo di esecuzione in CI andranno spostati in uno script di benchmark separato.
* **Dipendenza GPL:** `sculta-3d` (GPL-3.0-or-later) è nelle `dependencies` di `@da/fabrication`, quindi viene sempre installata (pur restando esclusa dal bundle Vite della PWA); se il tool venisse distribuito, spostarla in `optionalDependencies` insieme al subpath `@da/fabrication/forma`.
* **3MF in slicer:** D014 è accettata con la sola validazione strutturale del `.3mf` (ZIP/XML, `unit="millimeter"`); l'apertura in uno slicer reale resta nelle verifiche fisiche di M5.
* **Si riprende quando:** l'adapter Forma viene collegato alla PWA (pannello **Esporta**) o si tocca `packages/fabrication` per il 3MF.

### 10.2 Volumi, collisioni e mesh di riferimento (M4, PR #25–#26)

* **Profondità massima del campionamento adattivo:** se `buildAdaptiveSamples` raggiunge `MAX_ADAPTIVE_DEPTH` (`4`) con uno spostamento ancora superiore a `MAX_LINEAR_STEP_MM` (`2,5 mm`), oggi non emette un avviso dedicato (avvisa solo al raggiungimento del tetto globale `MAX_COLLISION_SAMPLES`).
* **Infittimento sulle fasi veloci delle camme:** `hasFastCamPhase` forza la bisezione solo fino a `depth < 2`, quindi su una fase `drop`/`snap` il passo minimo è `base_step_deg / 4` (con passo base `20°` si scende a `5°`, più largo di una fase `snap` di `3°`). Se servisse più precisione, legare la profondità all'ampiezza della fase invece di un valore fisso, valutando il costo in campioni.
* **Scalatura mesh su proxy cilindrico:** `fitMeshToProxy` scala la mesh sul prisma quadrato circoscritto (`2r × 2r × h`), quindi gli spigoli della mesh possono sporgere dal cilindro; valutare se tenere questa convenzione o scalare sul cilindro inscritto.
* **Si riprende quando:** si toccano `packages/core/src/collisions/` o `apps/web/src/viewport/meshLoader.ts`.

### 10.3 Viewport 3D, Web Worker e benchmark (M3, PR #15–#24)

* **Scostamenti di fase nei moti dei benchmark (rilevante per M6):** nei 4 fixture benchmark (`benchmark_koi_wave`, `benchmark_dino_walk`, `benchmark_hand_crank_bird`, `benchmark_woodpecker`) gli scostamenti massimi dei `motions` restano alti per sfasamento tra curva voluta e ottenuta; prima di usarli come riferimento automatico nella sintesi M6 conviene riallineare le fasi oppure documentare che lo scarto atteso include la fase.
* **Frame dei membri in `scene3d.ts`:** la viewport 3D calcola ancora direttamente i solutori di meccanismi/cremagliera e lo spostamento `layer * layerStep` (D017 lo consente per i membri, non per le `parts`), ma converrà derivare anche quelli da `resolveAttachFrame` per azzerare il rischio di divergenza.
* **Vista esplosa:** i meccanismi si spostano di `(layer + 1) · 11,2 mm` lungo l'asse mentre le parti si spostano di `36 mm` lungo il proprio `w`, staccandosi dal membro a cui sono collegate; decidere se è l'effetto desiderato o se sommare lo spostamento del membro padre.
* **Web Worker (`useAnalysis`):** nessuna attesa (debounce) e invio dell'intero `ProjectReport` via `postMessage` a ogni modifica; durante il ricalcolo resta brevemente visibile il report precedente (`null` al primo caricamento). Da rivedere se su progetti grandi cala la fluidità.
* **Selezione e test E2E:** `isSelected` in `Viewport3D.tsx` evidenzia in entrambe le direzioni del prefisso (selezionando una sezione si illuminano tutti i figli); i test E2E di apertura file dipendono dal fallback senza `showOpenFilePicker` e il test sullo slider `setting-explode_default` dipende da `step = 0.05`.
* **Si riprende quando:** si prepara M6 (per i benchmark) o si torna su `apps/web/src/viewport/` e `apps/web/src/project/analysis.ts`.
