/* Server tests (tests/server): the real Rust, `ide server run`, in Edge, for what the mocks can't show (shells, git).
   Its own port, app data and herdr-core session, so it never touches the user's IDE. The token is written up front,
   so the tests know the sign-in URL. */
import { defineConfig } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = Number(process.env.SERVER_TEST_PORT ?? 47320);
const url = `http://127.0.0.1:${port}`;
const data = join(tmpdir(), `ide-server-test-${port}`);
mkdirSync(data, { recursive: true });
writeFileSync(join(data, "webapp-token"), "test");

export default defineConfig({
  testDir: "tests/server",
  use: { baseURL: url, channel: "msedge", viewport: { width: 1920, height: 1080 } },
  webServer: {
    command: `npm run build && npm run server -- --port ${port} --data "${data}"`,
    url: `${url}/?token=test`,
    // Its own target directory too: a running dev build locks target/debug/ide.exe.
    env: { HC_SESSION: `ide-test-${port}`, CARGO_TARGET_DIR: "src-tauri/target/server-test" },
    reuseExistingServer: true,
    timeout: 600_000,
  },
});
