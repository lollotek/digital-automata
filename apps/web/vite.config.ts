import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig(({ mode }) => {
  // Porte del worktree da `.env.local` nella radice (scripts/worktree.mjs, development.md §2).
  const env = { ...loadEnv(mode, repoRoot, ""), ...process.env };
  const webPort = Number(env.WEB_PORT || 5173);
  const apiPort = Number(env.API_PORT || 8765);

  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: "autoUpdate",
        includeAssets: ["icon.svg"],
        manifest: {
          name: "Digital Automata",
          short_name: "Automata",
          description: "Progettazione e simulazione cinematica di automata meccanici",
          lang: "it",
          display: "standalone",
          background_color: "#ffffff",
          theme_color: "#ffffff",
          icons: [
            { src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
            { src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "maskable" },
          ],
        },
        workbox: {
          globPatterns: ["**/*.{js,css,html,svg,woff2,wasm}"],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        },
      }),
    ],
    optimizeDeps: {
      exclude: ["manifold-3d"],
    },
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    define: {
      "import.meta.env.VITE_API_URL": JSON.stringify(`http://127.0.0.1:${apiPort}`),
    },
    server: { host: "127.0.0.1", port: webPort, strictPort: true },
    preview: { host: "127.0.0.1", port: webPort, strictPort: true },
  };
});
