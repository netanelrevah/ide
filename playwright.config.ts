/* UI tests (tests/ui): the Vite dev server in Edge, the Chromium that WebView2 is, so no browser download. */
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/ui",
  use: { baseURL: "http://localhost:1420", channel: "msedge", viewport: { width: 1920, height: 1080 } },
  webServer: { command: "npm run dev", url: "http://localhost:1420", reuseExistingServer: true },
});
