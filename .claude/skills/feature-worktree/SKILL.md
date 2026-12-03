---
name: feature-worktree
description: Porta una feature di Digital Automata dal worktree alla PR con CI verde. Da usare quando si inizia una nuova feature, fix, modifica ai documenti o lavoro di manutenzione su questo repository.
---

# Feature in un worktree dedicato (D011, D013, D015)

## 1. Crea il worktree

Dal checkout principale aggiornato (`git fetch origin` e `main` allineato a `origin/main`):

```
pnpm wt:new <nome-breve> --type feat|fix|docs|chore
```

Crea `../digital-automata-wt/<type>-<nome>` sul branch `<type>/<nome>`, con porte dedicate in `.env.local`, e installa le dipendenze TS e Python. Lavora **solo** in quella cartella.

## 2. Implementa

- Leggi prima `docs/decisions.md` e la parte di `docs/` che riguarda la feature.
- Scrivi i test del livello giusto (`docs/development.md` §3) insieme al codice.
- Se tocchi lo schema di `automa.json`: Zod in `packages/schema/src/automa.ts`, `pnpm schema:gen`, fixture in `fixtures/`, migrazione e `docs/schema_json.md` (regola 4 di AGENTS.md).
- Commit piccoli in Conventional Commits, messaggio in italiano: `feat(core): …`.

## 3. Verifica

```
pnpm check
pnpm test:e2e        # se tocchi apps/web
pnpm validate fixtures/*.automa.json
```

Tutto deve essere verde senza warning. Per modifiche visive usa la skill `visual-check`.

## 4. PR

- `git push -u origin <branch>` (chiede conferma).
- `gh pr create --base main` con titolo Conventional Commits e descrizione: cosa cambia, come è stato verificato, cosa resta fuori.
- Dalle shell sandbox `gh` non vede il login: lancia i comandi `gh` nel pannello Terminale.
- Controlla la CI (`gh pr checks`). Se è rossa, correggi e ripeti.

## 5. Merge (D015)

**Mai** fare il merge senza un ok esplicito dell'utente nella conversazione per quella PR. Con l'ok: `gh pr merge --squash --delete-branch`, poi `pnpm wt:rm <nome> --type <type>`.
