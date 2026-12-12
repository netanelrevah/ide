/* npm run local-update: builds this checkout as a version just above the canary lane's, signed with the key in
   TAURI_SIGNING_PRIVATE_KEY, serves it on localhost and points the installed IDE's updater at it until it's downloaded.
   The next canary is above it again. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

if (!process.env.TAURI_SIGNING_PRIVATE_KEY)
  throw new Error("TAURI_SIGNING_PRIVATE_KEY isn't set: the updater takes signed builds only");
const windows = process.platform === "win32";
const folder = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "ide"),
  userConfig = join(folder, "config.toml");
const before = existsSync(userConfig) ? readFileSync(userConfig, "utf8") : undefined;
if (before?.includes("[updates]")) throw new Error(`${userConfig} has an [updates] table already: remove it first`);

const lane = execFileSync("gh", ["release", "download", "canary", "--pattern", "latest.json", "--output", "-"], {
  encoding: "utf8",
});
const version = `${JSON.parse(lane).version}.${Math.floor(Date.now() / 1000)}`;
const buildConfig = join(tmpdir(), "ide-local-update.json");
writeFileSync(buildConfig, JSON.stringify({ version }));
execFileSync("npm", ["run", "release", "--", "--config", buildConfig], { stdio: "inherit", shell: windows });

const [platform, bundle] = windows
  ? ["windows-x86_64", `nsis/ide_${version}_x64-setup.exe`]
  : ["darwin-aarch64", "macos/ide.app.tar.gz"];
const file = join("src-tauri", "target", "release", "bundle", bundle);
const signature = readFileSync(`${file}.sig`, "utf8");
const restore = () => (before === undefined ? rmSync(userConfig, { force: true }) : writeFileSync(userConfig, before));
process.on("SIGINT", () => {
  restore();
  process.exit(130);
});

let manifest = "";
const server = createServer((request, response) => {
  if (request.url === "/latest.json") return response.end(manifest);
  if (request.url !== `/${basename(file)}`) return response.writeHead(404).end();
  response.end(readFileSync(file), () => {
    restore();
    server.close();
    console.log(`Downloaded: the tray's "Restart to update" installs ${version}`);
  });
});
server.listen(0, "127.0.0.1", () => {
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  manifest = JSON.stringify({ version, platforms: { [platform]: { url: `${origin}/${basename(file)}`, signature } } });
  mkdirSync(folder, { recursive: true });
  writeFileSync(userConfig, `${before ?? ""}\n[updates]\nendpoint = "${origin}/latest.json"\n`);
  console.log(`Serving ${version}: the tray's settings → Check for updates (Ctrl+C gives up)`);
});
