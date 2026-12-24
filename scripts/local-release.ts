/* npm run local-release: builds this checkout, signed with the key in TAURI_SIGNING_PRIVATE_KEY (else
   `~/.tauri/ide.key`), into the user config's `[updates] folder`, which the installed IDE reads next to its lane,
   the later build winning. */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const tauriHome = join(homedir(), ".tauri");
const defaultKey = join(tauriHome, "ide.key");
// Tauri takes the key's text or its file's path.
process.env.TAURI_SIGNING_PRIVATE_KEY ||= existsSync(defaultKey) ? defaultKey : "";
if (!process.env.TAURI_SIGNING_PRIVATE_KEY)
  throw new Error(
    `TAURI_SIGNING_PRIVATE_KEY isn't set and ${defaultKey} is missing: the updater takes signed builds only`,
  );
const windows = process.platform === "win32";
const userConfig = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "ide", "config.toml");
// No default: the IDE takes updates only from a folder the user named.
const folder = existsSync(userConfig)
  ? readFileSync(userConfig, "utf8").match(/^folder\s*=\s*['"](.+)['"]\s*$/m)?.[1]
  : undefined;
if (!folder) throw new Error(`${userConfig} has no [updates] folder = '<path>'`);

// A canary's version and build time, marked local: the later of the two wins (release.yml).
const version = `${JSON.parse(readFileSync("package.json", "utf8")).version}-canary.${Math.floor(Date.now() / 1000)}.local`;
const buildConfig = join(tmpdir(), "ide-local-release.json");
writeFileSync(buildConfig, JSON.stringify({ version }));
// Tauri's config takes it for the bundle, build.rs for the binary.
process.env.IDE_VERSION = version;
execSync(`npm run release -- --config "${buildConfig}"`, { stdio: "inherit" });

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
