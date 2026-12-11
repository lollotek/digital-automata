# Digital Automata Bridge — Addon Blender (M8)

Addon unidirezionale per Blender **4.2+ / 5.x** che importa il pacchetto `.zip` esportato dalla PWA / backend locale (`POST /api/export/blender-bundle`), organizza la scena in collezioni, applica i driver angolari su `theta_deg`, crea gli oggetti di controllo bloccati per la futura fase bidirezionale (D009) e gestisce la reimportazione senza sovrascrivere parti bloccate, sezionate o scolpite.

## Installazione rapida in Blender

1. Copia (o crea un link simbolico di) `blender/digital_automata_bridge/` nella cartella addon utente di Blender (es. `C:\Users\...\AppData\Roaming\Blender Foundation\Blender\5.1\scripts\addons\digital_automata_bridge`).
2. In Blender apri **Edit → Preferences → Add-ons**, cerca **Digital Automata Bridge** e attivalo.
3. Nella 3D View premi `N` e apri la scheda **Digital Automata**.

## Convenzioni della scena

- **Unità 1:1 mm:** `scale_length = 0.001`, `length_unit = 'MILLIMETERS'` (1 unità Blender = 1 mm, identico agli STL e a `automa.json`).
- **Proprietà personalizzate:** ogni oggetto gestito porta `automa_id`, `params_hash`, `role` (`mechanical` | `shell` | `control`), `automa_locked`, `automa_imported_mesh_digest`.
- **Protezione scultura e split:** una parte non viene mai sovrascritta alla reimportazione se `locked_manual_edits: true` (nel progetto o in Blender), se ha figli di uno split marcati con `automa_split_parent == <id>` (usando il pulsante **Marca come pezzo sezionato (split)** nel pannello dopo `Separate`), o se la mesh è stata modificata/scolpita rispetto all'import originale.
- **Animazione parziale (`theta_deg`):** nell'MVP lo slider `θ (gradi)` pilota tramite driver *Simple Expressions* solo gli elementi a rotazione continua (alberi, ingranaggi, camme, manovelle e dischi eccentrici). Bielle, bilancieri, gioghi, cremagliere e parti attaccate a membri restano alla posa di montaggio `θ = 0` (l'animazione completa via posa campionata è tracciata in `docs/futures_ideas.md` §10.0b).

## Verifica automatizzata su Blender reale e Blender MCP

Imposta `BLENDER_PATH` in `.env.local` (vedi `.env.example`), ad esempio:

```ini
BLENDER_PATH=D:\programmi\Blender\blender.exe
```

Poi esegui lo script di verifica dello scenario completo "Fatto quando" (import v1 → split e scultura di `part_head` → reimport v2 con rapporto ingranaggi cambiato → verifica preservazione e report d'impatto):

```powershell
& $env:BLENDER_PATH --background --python blender/scripts/verify_m8_scenario.py -- --pkg-v1 <v1.zip> --pkg-v2 <v2.zip>
```

Per l'ispezione visiva con **Blender MCP**: apri Blender in GUI con l'addon **BlenderMCP** attivo e il file `.blend` prodotto dallo script (oppure importa il `.zip` dal pannello `N → Digital Automata`).
