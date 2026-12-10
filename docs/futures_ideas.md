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

### 10.1 Spike M5b — adapter Forma / Sculta (PR #28, D014)

* **Copertura dei test:** in `packages/fabrication/src/forma.ts` le operazioni `groove`, `d_flat` e `marker_notch` non sono esercitate da `forma-spike.test.ts` (mancano alberi e provini a tacche; `pocket` è provata solo sulla camma positiva). La sintassi di `pipe(rOut, rIn, width)` per le gole circlip non è verificata.
* **Parità geometrica tra kernel:** la tacca dei provini è `size × size·1,4` in `manifold-3d` e `size × size` in Forma; la tasca usa margini diversi (`+0,5` vs `+0,05`); `d_flat` e `groove` in Forma non controllano `category === "shaft"` come fa `stl.ts`. Allineare le due traduzioni o estrarre le quote comuni.
* **Testo in rilievo dei provini:** Forma usa `text3d` al posto delle cifre vettoriali a 7 segmenti di M5a, quindi il tratto minimo di `0,8 mm` non è garantito; da verificare anche se `text3d` è centrato sulla `position` dell'IR come in `manifold-3d`.
* **Scostamento dal profilo:** il test verifica solo `irToMeshMaxMm`; `meshBoundaryToIrMaxMm` viene calcolato ma non asserito, mentre D014 dichiara uno scostamento ≤ `0,0001 mm` in entrambe le direzioni.
* **Numeri in D014:** i tempi in millisecondi dipendono dalla macchina e non coincidono con quelli della descrizione della PR (su `gear_2` lo scarto arriva a ~8–13×, non 3–8×); meglio riportare solo i rapporti.
* **Benchmark in `pnpm check`:** lo spike gira a ogni `pnpm check` e in CI (timeout 60 s, `console.table` a ogni esecuzione); spostarlo in uno script di benchmark separato o attivarlo con una variabile d'ambiente.
* **Robustezza di `forma.ts`:** `initForma` memorizza anche una promise rifiutata (nessun nuovo tentativo dopo un caricamento WASM fallito) e ignora un `wasmSource` diverso nelle chiamate successive; `Math.min(...verts.map(...))` in `measureProfileDeviationMm` può superare il limite di argomenti su STL grandi (usare un ciclo).
* **Dipendenza GPL:** `sculta-3d` (GPL-3.0-or-later) è nelle `dependencies` di `@da/fabrication`, quindi viene sempre installata; se il tool venisse distribuito, spostarla in `optionalDependencies` insieme al subpath `@da/fabrication/forma`.
* **3MF in slicer:** D014 è accettata con la sola validazione strutturale del `.3mf` (ZIP/XML, `unit="millimeter"`); l'apertura in uno slicer reale resta nelle verifiche fisiche di M5.
* **Si riprende quando:** l'adapter Forma viene collegato alla PWA (pannello **Esporta**) o si tocca `packages/fabrication` per il 3MF.
