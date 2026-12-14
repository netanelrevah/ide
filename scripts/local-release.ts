/* npm run local-release: builds this checkout, signed with the key in TAURI_SIGNING_PRIVATE_KEY, into the user config's
   `[updates] folder`, which the installed IDE reads next to its lane, the later build winning. */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

if (!process.env.TAURI_SIGNING_PRIVATE_KEY)
  throw new Error("TAURI_SIGNING_PRIVATE_KEY isn't set: the updater takes signed builds only");
const windows = process.platform === "win32";
const userConfig = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "ide", "config.toml");
const folder = readFileSync(userConfig, "utf8").match(/^folder\s*=\s*['"](.+)['"]\s*$/m)?.[1];
if (!folder) throw new Error(`${userConfig} has no [updates] folder = '<path>'`);

// A canary's version and build time, marked local: the later of the two wins (release.yml).
const version = `${JSON.parse(readFileSync("package.json", "utf8")).version}-canary.${Math.floor(Date.now() / 1000)}.local`;
const buildConfig = join(tmpdir(), "ide-local-release.json");
writeFileSync(buildConfig, JSON.stringify({ version }));
execFileSync("npm", ["run", "release", "--", "--config", buildConfig], { stdio: "inherit", shell: windows });

const [platform, bundle, name] = windows
  ? ["windows-x86_64", `nsis/ide_${version}_x64-setup.exe`, "ide-setup.exe"]
  : ["darwin-aarch64", "macos/ide.app.tar.gz", "ide.app.tar.gz"];
const built = join("src-tauri", "target", "release", "bundle", bundle);
mkdirSync(folder, { recursive: true });
copyFileSync(built, join(folder, name));
const url = pathToFileURL(join(folder, name)).href,
  signature = readFileSync(`${built}.sig`, "utf8");
writeFileSync(join(folder, "latest.json"), JSON.stringify({ version, platforms: { [platform]: { url, signature } } }));
console.log(`Released ${version} to ${folder}: the tray's settings → Check for updates`);
