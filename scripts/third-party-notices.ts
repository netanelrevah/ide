/* npm run build's last step: the license files of every npm package and Rust crate the app ships, into
   dist/third-party-notices.txt (embedded in the app with the UI; Settings shows it). Packages sharing a text share
   one copy of it. */
import { execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Package = { name: string; version: string; license: string; folder: string };

const licenseFile = /^(licen[cs]e|copying|notice)/i;

function readNpmPackages(): Package[] {
  const lock: { packages: Record<string, { version?: string; license?: string; dev?: boolean }> } = JSON.parse(
    readFileSync("package-lock.json", "utf8"),
  );
  return Object.entries(lock.packages)
    .filter(([folder, entry]) => folder && !entry.dev && existsSync(folder))
    .map(([folder, entry]) => ({
      name: folder.slice(folder.lastIndexOf("node_modules/") + "node_modules/".length),
      version: entry.version ?? "",
      license: entry.license ?? "unknown",
      folder,
    }));
}

type Metadata = {
  packages: {
    id: string;
    name: string;
    version: string;
    license?: string;
    manifest_path: string;
    targets: { kind: string[] }[];
  }[];
  resolve: { root: string; nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }[] };
};

// The crates the app links on this platform: normal dependencies, never through a build script or a proc macro.
function readCrates(): Package[] {
  const host = execSync("rustc --print host-tuple", { encoding: "utf8" }).trim();
  const metadata: Metadata = JSON.parse(
    execSync(
      `cargo metadata --format-version 1 --locked --manifest-path desktop/Cargo.toml --filter-platform ${host}`,
      {
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
      },
    ),
  );
  const packages = new Map(metadata.packages.map((crate) => [crate.id, crate]));
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const linked = new Set<string>();
  const visit = (id: string) => {
    if (linked.has(id) || packages.get(id)!.targets.some((target) => target.kind.includes("proc-macro"))) {
      return;
    }
    linked.add(id);
    for (const dependency of nodes.get(id)!.deps) {
      if (dependency.dep_kinds.some((kind) => kind.kind === null)) {
        visit(dependency.pkg);
      }
    }
  };
  visit(metadata.resolve.root);
  linked.delete(metadata.resolve.root);
  return [...linked].map((id) => {
    const crate = packages.get(id)!;
    return {
      name: crate.name,
      version: crate.version,
      license: crate.license ?? "unknown",
      folder: join(crate.manifest_path, ".."),
    };
  });
}

const packagesByText = new Map<string, string[]>();
const withoutText: string[] = [];
for (const pack of [...readNpmPackages(), ...readCrates()]) {
  const title = `${pack.name} ${pack.version} (${pack.license})`;
  const texts = readdirSync(pack.folder)
    .filter((file) => licenseFile.test(file))
    .map((file) => readFileSync(join(pack.folder, file), "utf8").replaceAll("\r\n", "\n").trim());
  if (!texts.length) {
    withoutText.push(title);
  }
  for (const text of texts) {
    packagesByText.set(text, [...(packagesByText.get(text) ?? []), title]);
  }
}

const rule = "=".repeat(80);
const sections = [...packagesByText].map(([text, titles]) => `${rule}\n${titles.join("\n")}\n${rule}\n\n${text}\n`);
if (withoutText.length) {
  sections.push(`${rule}\nNo license file in the package\n${rule}\n\n${withoutText.join("\n")}\n`);
}
writeFileSync(
  join("dist", "third-party-notices.txt"),
  `The IDE includes this third-party software.\n\n${sections.join("\n")}`,
);
