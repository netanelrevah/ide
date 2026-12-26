/* UI tests (tests/ui): the Vite dev server in Edge, the Chromium that WebView2 is, so no browser download. A worktree
   testing beside another sets its own UI_TEST_PORT, or it would reuse the other's server and test its code. */
import { defineConfig } from "@playwright/test";

const port = Number(process.env.UI_TEST_PORT ?? 1420);
const url = `http://localhost:${port}`;

export default defineConfig({
  testDir: "tests/ui",
  fullyParallel: true,
  // A quarter of a desktop's cores: half of them loads mermaid too slowly for its tests' 5s. A CI runner's 4 make 2.
  workers: process.env.CI ? "50%" : "25%",
  use: {
    baseURL: url,
    channel: "msedge",
    viewport: { width: 1920, height: 1080 },
    // The page tells its OS by this: Windows on any runner, unless a test says otherwise.
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
  },
  webServer: { command: `npm run dev -- --port ${port}`, url, reuseExistingServer: true },
});
