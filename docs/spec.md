# spec.md — Specifiche Funzionali e Casi d'Uso (v0.5)

> Novità v0.5: catalogo di meccanismi oltre il 4-bar, moti desiderati (`motions`) e sintesi semplificata, set di ingranaggi definito, tutti i cedenti di camma, gravità con verifiche analitiche, periodo macchina, impostazioni utente. Le decisioni sono in `decisions.md`.

## 1. Scopo e perimetro del sistema

Strumento **personale** (D001) per progettare, simulare cinematicamente e preparare alla fabbricazione **automata meccanici da piedistallo o da parete**, azionati da **una manovella o un piccolo motore**.

* **Fabbricazione:** stampa 3D (FDM/resina) come processo principale; pannelli 2D/2.5D (laser, fresatura leggera); tondini, assi e minuteria commerciale quando conviene; **fermi e raccordi stampabili** (albero a D, gole per *circlip*, tenoni) senza colla.
* **Approccio:** l'utente **ragiona per moti** (cosa deve muoversi, come e quando nel ciclo). Nell'MVP imposta i meccanismi e il sistema ne **analizza** il moto confrontandolo con il moto desiderato; segue una **sintesi semplificata** che propone il meccanismo più semplice per un moto descritto (D002). Il *walking cycle* è un'animazione del ciclo, non locomozione.

### 1.1 Cosa copre

* **Timeline angolare** legata all'albero principale, con **periodo macchina** (§3.1) quando alberi secondari compiono cicli diversi.
* **Catalogo meccanismi a 1 grado di libertà** (D003), ordinati per semplicità:

| Meccanismo | Moto in uscita tipico |
| --- | --- |
| Manovella diretta (`crank_direct`) | rotazione continua (eventualmente rapportata) |
| Eccentrico (`eccentric`) | oscillazione/traslazione quasi sinusoidale |
| Glifo di Scott (`scotch_yoke`) | traslazione sinusoidale pura |
| Biella-manovella (`slider_crank`) | traslazione alternata |
| Glifo oscillante (`slotted_lever`) | oscillazione con ritorno rapido |
| Quadrilatero articolato (`four_bar`) | oscillazione o traiettoria del punto di biella |
| Camma radiale (`radial_cam`) | qualsiasi legge con pause, salite e cadute |
| Onda multi-fase (`multi_phase_wave`) | serie di stadi uguali sfasati (segmenti, ali, code) |

* **Ingranaggi e trasmissioni** (D004): cilindrici a denti diritti esterni con spostamento di profilo, pignone-cremagliera, conici a denti diritti a 90°.
* **Camme** (D005): cedente traslante od oscillante; contatto a coltello, a rullo o piatto; leggi `dwell`, `cycloidal`, `harmonic`, `polynomial_345`, `drop`, `snap`; disassamento del cedente; ritorno per gravità, molla esterna o positivo.
* **Gravità** (D006) con verifiche analitiche.
* **Collocazione interna ed esterna**, volumi *proxy*, zone sicure e vietate, **aperture di passaggio** (`exit_ports`), verifica collisioni sul periodo macchina.
* **Tolleranze calibrate** con provini fisici, override per elemento e tipo di accoppiamento, raccordi stampabili.
* **Export:** `automa.json` (fonte di verità), SVG/DXF, STL, STEP, bridge verso Blender (unidirezionale nell'MVP).
* **Impostazioni utente** (§3.7).

### 1.2 Fuori perimetro (MVP)

* Dinamica di forze, coppie, molle ed elastici; motore fisico (D006). La gravità entra solo con verifiche analitiche.
* Meccanismi intermittenti (croce di Malta, cricchetto), leveraggi a 6+ membri, cinematica spaziale.
* Ingranaggi esclusi da D004.
* FEM, fluidodinamica, analisi termica; scultura organica nella web app (delegata a Blender).
* Round-trip bidirezionale con Blender (D009).

---

## 2. Flusso di lavoro end-to-end

```mermaid
flowchart TD
    A["1. Concept: supporto, volumi, aperture, gravità"] --> M["2. Moti desiderati (motions) sulla timeline"]
    M --> B["3. Meccanismi e trasmissioni<br/>(manuale o proposti dalla sintesi)"]
    B --> C["4. Viewport + verifica sul periodo macchina<br/>(collisioni, angoli, gravità, scarto dal moto voluto)"]
    C --> D{"Valido?"}
    D -- "No" --> B
    D -- "Sì" --> E["5. Provini fisici → tolleranze + raccordi"]
    E --> F["6. Export: automa.json"]
    F --> G1["SVG / DXF / STL (nella PWA)"]
    F --> G2["STEP (backend locale)"]
    F --> G3["Blender: split & scultura"]
    G1 --> H["Fabbricazione & assemblaggio"]
    G2 --> H
    G3 --> H
```

---

## 3. Requisiti funzionali

### 3.1 Timeline e periodo macchina

* L'angolo di riferimento `θ` è quello dell'**albero principale** (`timeline.master_shaft_id`).
* Il **periodo macchina** è il minimo `θ` dopo cui *tutti* gli alberi tornano in fase: con rapporti razionali ridotti `p/q` rispetto all'albero principale è `360° × mcm(q)`. Esempio: albero secondario a rapporto 1/2 → periodo 720°.
* Timeline con scrub, riproduzione continua, passo-passo, tracce per ogni moto e ogni meccanismo, marcatori degli eventi (pause, cadute, allarmi).
* Il sistema avvisa se il periodo supera una soglia configurabile (rapporti "scomodi" come 17/53).

### 3.2 Moti desiderati (`motions`)

* Un moto descrive **cosa** deve fare un'uscita, indipendentemente dal meccanismo: `rotate`, `oscillate` (angolo), `translate` (corsa), `path` (traiettoria chiusa di un punto).
* Si definisce con chiavi sulla timeline (posizione + legge di raccordo) o con parametri rapidi (ampiezza, fase, pause, rapporto andata/ritorno).
* **Analisi (MVP):** se un meccanismo è collegato al moto, la timeline sovrappone moto voluto e moto ottenuto e calcola lo scarto massimo.
* **Sintesi semplificata (milestone dedicata):** dato un moto, il sistema propone candidati ordinati per semplicità e li dimensiona:

| Moto richiesto | Candidati (dal più semplice) | Dimensionamento |
| --- | --- | --- |
| Rotazione rapportata | ingranaggi, manovella diretta | combinazioni di denti/modulo |
| Oscillazione/traslazione sinusoidale | eccentrico, glifo di Scott, biella-manovella | forma chiusa (raggio = ampiezza) |
| Oscillazione con ritorno rapido | glifo oscillante, 4-bar manovella-bilanciere | forma chiusa da ampiezza + rapporto dei tempi |
| Legge arbitraria con pause/cadute | camma | esatto: il profilo deriva dalla legge |
| Traiettoria chiusa di un punto | 4-bar (punto di biella) | ottimizzazione numerica (approssimata) |

### 3.3 Meccanismi, ingranaggi e camme

* **Piano di lavoro:** ogni meccanismo planare vive in un piano perpendicolare al suo albero, con coordinate locali 2D e un **livello** (`layer`) lungo l'asse per impilare i membri senza interferenze.
* **4-bar:** classificazione Grashof (manovella-bilanciere, doppia manovella, doppio bilanciere, non Grashof), ramo di montaggio (aperto/incrociato), punto di biella, **angolo di trasmissione** con avviso (< 40° o > 140°, configurabile) e blocco se il meccanismo non si chiude a un angolo del ciclo.
* **Onda multi-fase:** composizione di `segment_count` stadi uguali (eccentrico, glifo di Scott o 4-bar) con sfasamento `phase_step_deg`; l'ampiezza è calcolata dallo stadio, non dichiarata.
* **Ingranaggi:** due modalità di progetto:
  * `from_teeth` — modulo e denti → interasse calcolato;
  * `from_center_distance` — interasse imposto dagli alberi + rapporto desiderato → combinazioni proposte, con spostamento di profilo per chiudere l'interasse.

  Controlli: sottotaglio (pochi denti), ricoprimento ≥ 1 (consigliato ≥ 1,2, sotto è un avviso), gioco applicato. Il rapporto è sempre **derivato** dai denti.
* **Camme:** profilo esatto dalla legge di moto e dal cedente; controlli di **angolo di pressione** (avviso/critico configurabili, applicati alla corsa spinta dalla camma), **raggio di curvatura** rispetto al rullo (no sottotaglio del profilo), forma del profilo per `drop` (discesa con legge cicloidale su arco breve, soggetta a verifica di gravità) e `snap` (gradino/rampa di scarico rapido compatibile con la geometria del cedente, ammesso solo con ritorno per gravità o molla).

### 3.4 Gravità

* `world.gravity` deriva dal tipo di supporto (piedistallo: `-Z`; parete: definibile) ed è modificabile.
* Verifiche analitiche lungo il periodo macchina, a un regime dato (`rpm` del drive):
  * **distacco del cedente**: con ritorno per gravità, l'accelerazione richiesta in discesa lungo la direzione del cedente non deve superare la componente di `g` utile (con margine configurabile); il report indica l'rpm massimo ammesso;
  * **ritorno impossibile**: cedente con ritorno per gravità ma orientato orizzontalmente o verso l'alto;
  * **parti non vincolate**: nell'MVP è un'euristica statica che segnala con avviso le parti con `joint_type` `running_fit` o `sliding_fit` oppure collegate a un meccanismo disattivato (`enabled: false`), come dettagliato in `schema_json.md` §5.5.
* Molle ed elastici: dichiarabili come `spring_external` (il sistema mostra i punti di ancoraggio ma non calcola forze).

### 3.5 Viewport, volumi, aperture e collisioni

* Stile *minimalist isometric line art* su sfondo bianco, contorni sottili, linee secondarie grigie, nessuna ombreggiatura; **spigoli nascosti semitrasparenti tratteggiati** di default (D010); vista esplosa a slider; evidenziazione cromatica della selezione.
* Camera ortografica libera (orbita, pan, zoom) e pulsante **Home** per la vista isometrica.
* Volumi *proxy* (box, cilindro, piano) con mesh di riferimento importabile e scalata sul proxy. "Modificabile" significa trasformabile (posizione, rotazione, scala), non modellabile.
* `safe_zone` vale per i componenti **interni**; i componenti **esterni** non devono intersecare il corpo del supporto se non attraverso un `exit_port`, che è un **corridoio consentito** (anteprima semitrasparente o sottrazione booleana).
* Collisioni su **inviluppi semplificati** (ingranaggi = cilindro di testa; coppie in presa escluse tra loro), campionamento **adattivo** (passo base configurabile, infittito dove le parti si muovono più veloci). Lo stato di validità è **calcolato** e non salvato nel progetto.

### 3.6 Calibrazione, accoppiamenti e raccordi

* Provini generati con valori in rilievo o tacche per le scale ridotte; ogni provino misura **uno o più parametri**, ciascuno con la sua serie e la sua scelta.
* Tolleranze globali + override per elemento o tipo di accoppiamento (`running_fit`, `sliding_fit`, `press_fit`, `gear_mesh`, `fixed`).
* Raccordi stampabili: albero a D, gola per *circlip*, tenone; disponibili sugli alberi stampati (gli alberi in tondino metallico hanno solo collari o fermi stampati).

### 3.7 Impostazioni utente

Pannello **Impostazioni** persistente nel browser ed esportabile in `settings.json`:

* **Viewport:** stile spigoli nascosti (`hidden` / `dashed_translucent` / `dashed` / `visible`), opacità, spessori, colori (linee, evidenziazione, allarmi), esploso predefinito, vista Home.
* **Simulazione:** passo di campionamento, soglie predefinite (angolo di pressione, angolo di trasmissione, margine sulla gravità), periodo macchina massimo.
* **Generali:** lingua, formato numeri, indirizzo del backend locale, cartella di export, preferenze di salvataggio.

Le soglie salvate in un progetto prevalgono sulle impostazioni utente.

### 3.8 Export

* `automa.json` sempre; SVG, DXF e STL generati **nella PWA** (funzionano offline); STEP generato dal **backend locale**; pacchetto per Blender (file-based).

---

## 4. Casi d'uso di riferimento

| Caso d'uso | Collocazione | Meccanismi tipici | Export |
| --- | --- | --- | --- |
| Animazione di camminata | supporto/esterno | 4-bar (punto di biella), ingranaggi | STEP, SVG/DXF, STL |
| Creature segmentate, ali, onde | esterno/dorso | onda multi-fase (eccentrici o 4-bar), camme | STL, SVG/DXF, STEP |
| Testa o personaggio a parete | interno al guscio | ingranaggi compatti, conici, camma con caduta e ritorno per gravità, aperture | STEP, STL + split in Blender |
| Oggetto che "becca" o scatta (es. picchio) | piedistallo | camma `snap` con ritorno per gravità o elastico | STL, STEP |

### 4.1 Automata reali di riferimento (benchmark)

I seguenti riferimenti reali guidano le verifiche di copertura del tool lungo le milestone (M3–M8) e tracciano chiaramente il confine tra MVP e prodotto completo (`futures_ideas.md`):

| Riferimento | Obiettivo meccanico | Copertura MVP | Gap tracciati per il post-MVP |
| --- | --- | --- | --- |
| **LEGO FORMA Koi (81000)** — [video](https://www.youtube.com/watch?v=QJ0m3K06ddc) | Onda fluida lungo il corpo del pesce azionata da manovella sul piedistallo | **Alta:** piedistallo, riduzioni, `multi_phase_wave` (stadi sfasati), scocche in Blender (M8) | Spina dorsale articolata in serie (segmento *n* incernierato a *n−1*) invece di segmenti indipendenti |
| **Dinosauro walking cycle** (Food For Robots) — [video](https://www.youtube.com/watch?v=rM5f7yJniYg) | Camminata completa sul posto su piedistallo (non locomozione), con meccanismi interni ed esterni al corpo | **Parziale:** piedistallo statico, collocazione `internal`/`external`, `exit_ports`, camminata stilizzata con 4-bar/camme indipendenti | Catene cinematiche in cascata (`camma → leveraggio → giunto mobile`) per gambe multi-giunto a 3 camme; importazione moti da Blender |
| **Hand crank bird** — [video](https://www.youtube.com/watch?v=VrmG7Ui_UMQ) | Uccello meccanico a manovella su piedistallo con battito d'ali / oscillazioni | **Media-Alta (approssimata):** manovella, camme/eccentrici, `four_bar`/`slider_crank`/`slotted_lever`, ritorno a gravità, `exit_ports`; le due ali si approssimano con due meccanismi sfasati | Leveraggi ramificati reali (un'unica asta che comanda entrambe le ali in un solo meccanismo) |
| **Woodpecker Automata** — [modello](https://cults3d.com/en/3d-model/art/woodpecker-automata) · [video](https://www.youtube.com/watch?v=zV1pnF3N_Sc) | Picchio su piedistallo a manovella con finte e scatto rapido (`snap`) del becco (elastico nel reale, gravità nell'MVP) | **Alta:** piedistallo, camma radiale `snap` multi-fase con cedente oscillante a rullo e ritorno a gravità, testa/corpo/tronco esterni | Forza elastica (dichiarabile solo come `spring_external`) |
| **Singing Bird on Wall** (Bliss Kolb) — [scheda](https://blisskolb.com/singing-bird-on-wall) | Automa a parete a manovella con 6–7 movimenti coordinati e canto | **Media:** `mount: "wall"`, gravità, batterie di camme e leve su rapporti diversi, `spring_external`; senza cavi non si trasmette il moto fino all'uccello in alto | Vite senza fine (*worm gear*), *star gear*, tiranti flessibili (*pull-cables*), catene `camma → leva → rinvio`; acustica del mantice/fischietto fuori perimetro |
| **Furby classico (1998)** — [video](https://www.youtube.com/watch?v=lEixhS4QOVs) | Movimenti multipli (occhi, becco, orecchie, dondolio) da un solo motore dentro un guscio compatto | **Bassa-Media (ciclico):** motore singolo, treni compatti, camme su rapporti diversi, `safe_zone` (M4), split in Blender (M8) | Camme a canale (doppio contorno in M5), cricchetti/frizioni, inversione motore ed encoder ottico, vite senza fine |

I casi costruibili nell'MVP (Koi, dinosauro con gambe a 4-bar, uccello a manovella approssimato, picchio con camma `snap`) vengono tradotti in fixture `automa.json` semplificati per verificare concretamente M3–M5 (`roadmap.md`).
