/* UI tests (tests/ui): the Vite dev server in Edge, the Chromium that WebView2 is, so no browser download. A worktree
   testing beside another sets its own UI_TEST_PORT, or it would reuse the other's server and test its code. */
import { defineConfig } from "@playwright/test";

const port = Number(process.env.UI_TEST_PORT ?? 1420);
const url = `http://localhost:${port}`;

export default defineConfig({
  testDir: "tests/ui",
  fullyParallel: true,
  workers: "25%", // the default, half the cores, loads mermaid too slowly for its tests' 5s
  use: { baseURL: url, channel: "msedge", viewport: { width: 1920, height: 1080 } },
  webServer: { command: `npm run dev -- --port ${port}`, url, reuseExistingServer: true },
});
