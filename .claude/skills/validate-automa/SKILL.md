---
name: validate-automa
description: Valida un file automa.json di Digital Automata e spiega i problemi trovati. Da usare quando l'utente chiede di controllare un progetto, quando un fixture fallisce o dopo una modifica allo schema.
---

# Validare un `automa.json`

1. Esegui dalla radice del repository:

   ```
   pnpm validate <percorso/file.automa.json> --json
   ```

   Exit code: 0 valido, 1 problemi, 2 errore d'uso.

2. Leggi il report: `issues[]` con `code`, `severity` (`error` / `warning`: solo gli errori rendono il progetto non valido), `path` (es. `mechanisms[0].phases[2]`), `message` ed eventuale `theta_deg`; `derived` con i valori ricalcolati (rapporti con segno, versi, rpm, periodo macchina, trasmissioni, escursioni dei meccanismi, scostamenti dei moti). `checked` elenca le regole verificate, `notYetChecked` quelle che arrivano nelle milestone successive (M2–M4): dillo esplicitamente all'utente, non dichiarare "valido" ciò che non è stato controllato.

3. Spiega ogni problema in italiano, indicando il campo e la correzione proposta. I codici strutturali sono in `packages/schema/src/rules.ts`, quelli cinematici in `packages/core/src/` (es. `graph.ts`); le regole in `docs/schema_json.md` §5.

4. Se l'utente vuole correggere il file, modifica solo i campi coinvolti e rilancia la validazione.

5. Se il problema è nello schema stesso (un caso legittimo rifiutato), non forzare il file: proponi una modifica allo schema e segui la regola 4 di AGENTS.md.
