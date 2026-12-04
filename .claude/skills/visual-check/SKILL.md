---
name: visual-check
description: Verifica visiva della PWA di Digital Automata con screenshot. Da usare dopo modifiche all'interfaccia, alla viewport o alle Impostazioni, prima di aprire una PR.
---

# Verifica visiva della PWA

1. Esegui i test E2E: `pnpm test:e2e`. Girano sulla build di produzione (vite preview) sulla porta `WEB_PORT + 1000` del worktree.

2. Per guardare l'interfaccia, avvia `pnpm dev` in background (o nel pannello Terminale) e apri `http://127.0.0.1:<WEB_PORT>` nel browser integrato (porta in `.env.local`, predefinita 5173). In alternativa usa uno script Playwright che salva screenshot nella cartella temporanea della sessione, mai nel repository.

3. Controlla in particolare:
   - editor dei parametri, albero del progetto, pannello diagnostica/derivati e timeline (scrub, riproduzione, marcatori, grafici voluto/ottenuto);
   - vista 2D SVG per piano (meccanismi planari, traiettoria del punto di biella, ruote cilindriche con evolvente) e, da M3, viewport 3D line-art su sfondo bianco con spigoli nascosti `dashed_translucent` di default (D010, `spec.md` §3.5);
   - testi in italiano, nessun elemento tagliato a 1280×760;
   - nessun errore in console.

4. Riporta all'utente cosa hai visto e allega gli screenshot rilevanti.

Le baseline di regressione visiva (`toHaveScreenshot`) arrivano con la viewport 3D in M3.
