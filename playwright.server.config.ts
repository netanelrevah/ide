/* Server tests (tests/server): the real Rust, `ide server run`, in Edge, for what the mocks can't show (shells, git).
   Its own port, app data and herdr-core session, so it never touches the user's IDE. The token is written up front,
   so the tests know the sign-in URL. */

import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const port = Number(process.env.SERVER_TEST_PORT ?? 47320);
const url = `http://127.0.0.1:${port}`;
const data = join(tmpdir(), `ide-server-test-${port}`);
const userConfig = join(data, "config");
mkdirSync(join(userConfig, "herdr-core"), { recursive: true });
writeFileSync(join(data, "webapp-token"), "test");
// As wide as the IDE's terminals: herdr-core's own 200 columns for an unwatched shell make bash's redraw of a wrapped
// prompt erase the line above it on a reload.
writeFileSync(join(userConfig, "herdr-core", "config.toml"), 'headless = "80x120"\n');

export default defineConfig({
  testDir: "tests/server",
  use: { baseURL: url, channel: "msedge", viewport: { width: 1920, height: 1080 }, trace: "retain-on-failure" },
  webServer: {
    command: `npm run build && npm run server -- --port ${port} --data "${data}"`,
    url: `${url}/?token=test`,
    // Its own target directory too: a running dev build locks target/debug/ide.exe.
    env: { HC_SESSION: `ide-test-${port}`, XDG_CONFIG_HOME: userConfig, CARGO_TARGET_DIR: "target/server-test" },
    reuseExistingServer: true,
    timeout: 600_000,
  },
});
