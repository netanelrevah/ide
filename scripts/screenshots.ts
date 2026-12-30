/* npm run screenshots -- <folder>: the project window, its Rust side mocked (tests/ui/mock-tauri.ts), at the four window
   sizes the views are made for, with the editor open and with the files tree open, as eight PNGs in `folder`. */

import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { createServer } from "vite";
import type { Scenario } from "../tests/ui/mock-tauri.ts";

const folder = process.argv[2];
if (!folder) {
  console.error("Usage: npm run screenshots '--' <folder>");
  process.exit(1);
}
// The screen too: the code's font size goes by its width. The heights leave out the taskbar.
const sizes = [
  { name: "2k-full", screen: 2560, width: 2560, height: 1360 },
  { name: "fhd-full", screen: 1920, width: 1920, height: 1000 },
  { name: "2k-split", screen: 2560, width: 1280, height: 1360 },
  { name: "fhd-split", screen: 1920, width: 960, height: 1000 },
];
const mock = `/@fs/${resolve("tests/ui/mock-tauri.ts").replaceAll("\\", "/")}`;
const project = "C:/work/alpha";
const openFile = `${project}/src/main.ts`;
const code = Array.from({ length: 80 }, (_, index) => `export const value${index} = ${index};\n`).join("");
const scenario: Scenario = {
  projects: [project, "C:/work/beta"],
  terminals: { [project]: ["t1"] },
  files: { [openFile]: code, [`${project}/src/app.ts`]: code, [`${project}/README.md`]: "# Alpha\n" },
  stdout: { call_git_status: ["## main", "M  src/app.ts", " M src/main.ts", "?? README.md"] },
};

const server = await createServer({ server: { port: 1430, strictPort: false } });
await server.listen();
const browser = await chromium.launch({ channel: "msedge" });
try {
  await Promise.all(
    sizes.map(async ({ name, screen, width, height }) => {
      const page = await browser.newPage({ viewport: { width, height }, screen: { width: screen, height } });
      await page.addInitScript(
        ([mocked, key, value]) => {
          window.scenario = mocked;
          localStorage.setItem(key, value);
        },
        [scenario, `last-file:${project}`, openFile] as const,
      );
      const url = server.resolvedUrls!.local[0]!;
      await page.route(url, async (route) => {
        const response = await route.fetch();
        const script = `<script type="module" src="${mock}"></script>`;
        await route.fulfill({ response, body: (await response.text()).replace("</head>", `${script}</head>`) });
      });
      await page.goto(url);
      await page.locator(".cm-content").waitFor();
      // The terminal fits its card 200 ms after its size settles.
      await page.waitForTimeout(1000);
      const shoot = async (view: string) => {
        const path = join(folder, `${view}-${name}-${width}x${height}.png`);
        await page.screenshot({ path });
        console.log(path);
      };
      await shoot("editor");
      await page.keyboard.press("Control+Alt+KeyF");
      await page.locator('.search-tree [data-key="src/main.ts"]').waitFor();
      await page.waitForTimeout(500);
      await shoot("files");
    }),
  );
} finally {
  await browser.close();
  await server.close();
}
