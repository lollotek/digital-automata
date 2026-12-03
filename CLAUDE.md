# Digital Automata

@AGENTS.md

## Note specifiche per Claude Code

- **Permessi e hook** (`.claude/settings.json`): i comandi di verifica (`pnpm check`, `pnpm test:*`, `pnpm validate`, `git` in lettura, `git add/commit`) sono consentiti; `git push`, `gh pr merge`, `git worktree remove`, `git branch -D` e `git reset --hard` chiedono conferma. Dopo ogni Edit/Write un hook formatta il file con Biome o Ruff.
- **Skill di progetto** (`.claude/skills/`):
  - `feature-worktree` — dal worktree alla PR con CI verde e merge solo su ok esplicito (D015);
  - `validate-automa` — validare un `automa.json` e spiegare i problemi;
  - `new-mechanism` — checklist per un nuovo meccanismo o trasmissione;
  - `visual-check` — verifica visiva della PWA con screenshot.
- **pnpm nelle shell sandbox:** se `pnpm` non è nel PATH usa `corepack pnpm …` (con `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`) oppure lancia direttamente `node scripts/check.mjs`.
- **gh:** il login è visibile solo dal pannello Terminale; lancia lì i comandi `gh` (PR, checks, merge).
- Screenshot e file temporanei vanno nella cartella scratchpad della sessione, mai nel repository.
