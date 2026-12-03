---
name: new-mechanism
description: Aggiunge un nuovo tipo di meccanismo o trasmissione a Digital Automata (schema, solutore, test, fixture, documentazione). Da usare quando si implementa un meccanismo del catalogo (spec.md §1.1) o una trasmissione (D004).
---

# Nuovo tipo di meccanismo

Verifica prima che il tipo sia nel catalogo MVP (`docs/spec.md` §1.1, D003/D004). Se è in `docs/futures_ideas.md`, fermati e chiedi.

## Checklist

1. **Schema** (`packages/schema/src/automa.ts`)
   - Aggiungi la variante a `Mechanism` (o `Transmission`) con i parametri di `docs/schema_json.md` §3.1/§3.2.
   - Aggiorna `MECHANISM_MEMBERS` / `TRANSMISSION_MEMBERS` con i membri collegabili.
   - Regole strutturali nuove in `rules.ts` con il loro codice.
   - `pnpm schema:gen`.

2. **Solutore** (`packages/core`, da M1)
   - Funzione pura `θ → pose dei membri`, in forma chiusa dove esiste (D006: niente integrazione nel tempo).
   - Diagnostica: chiusura, angoli limite, singolarità, con l'angolo `θ` in cui si verificano.
   - Geometria 2D solo qui (D008).

3. **Test**
   - Unitari su casi noti calcolati a mano (riporta il calcolo nel commento).
   - Proprietà con fast-check: chiusura dei vincoli (errore < 1e-9 mm), periodicità sul periodo macchina, continuità.
   - Un fixture in `fixtures/` che usa il meccanismo, valido per `pnpm validate`.

4. **Documentazione**
   - `docs/schema_json.md` (parametri, membri, regole) e, se cambia un comportamento, `docs/spec.md`.

5. **Verifica**: `pnpm check` verde, poi PR con la skill `feature-worktree`.
