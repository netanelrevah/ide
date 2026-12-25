import { defineConfig } from "vite";

export default defineConfig({
  root: "src",
  clearScreen: false,
  // Only expose VITE_ vars to the browser (never TAURI_* — GHSA-2rcp-jvr4-r259).
  envPrefix: ["VITE_"],
  oxc: {
    jsx: {
      runtime: "automatic",
      importSource: "preact",
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/core/**", "**/cli/**", "**/desktop/**", "**/target/**"] },
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    // WebView2 updates itself; Chromium 136 has all of ES2025 (tsconfig's lib), so nothing is down-levelled.
    target: "chrome136",
    sourcemap: !!process.env.TAURI_DEBUG,
    minify: !process.env.TAURI_DEBUG,
    // Assets as files, never data: URIs — the CSP (default-src 'self') blocks those.
    assetsInlineLimit: 0,
    // The bundle loads from the exe, not the network: splitting the main chunk (CodeMirror, xterm.js) gains nothing.
    chunkSizeWarningLimit: 1024,
  },
});
