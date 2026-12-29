/* A tab of `ide server run` (playwright.server.config.ts): the real Rust, with shells in its own herdr-core. */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

// ponytail: the temporary projects, and their shells in the test's herdr-core, outlive the run.
/** A new project, `prepare`d before its page opens. */
const openProject = async (page: Page, prepare = (_: string) => {}) => {
  const project = mkdtempSync(join(tmpdir(), "ide-project-"));
  prepare(project);
  await page.goto("/?token=test");
  await page.goto(`/project?project=${encodeURIComponent(project)}`);
  return project;
};

const terminal = (page: Page) => page.locator(".panes:not([inert]) .layer:not([hidden])");
/** Types a line into the shell that prints `<label>-<script's value>`: node's, so any OS's shell runs it. */
const printInShell = (page: Page, label: string, script: string) =>
  terminal(page)
    .locator(".xterm-helper-textarea")
    .pressSequentially(`node -e "console.log('${label}-' + ${script})"\n`);
const openShell = async (page: Page) => {
  await openProject(page);
  await page.getByRole("button", { name: "Click to open Terminal" }).click();
};

test("a project's shell runs what's typed", async ({ page }) => {
  await openShell(page);
  await printInShell(page, "shell", "6 * 7");
  await expect(terminal(page).locator(".xterm-rows")).toContainText("shell-42");
});

test("a reload reattaches the shell, its output kept", async ({ page }) => {
  await openShell(page);
  await printInShell(page, "before", "6 * 7");
  await expect(terminal(page).locator(".xterm-rows")).toContainText("before-42");
  await page.reload();
  await expect(terminal(page).locator(".xterm-rows")).toContainText("before-42");
  await printInShell(page, "after", "6 * 7");
  await expect(terminal(page).locator(".xterm-rows")).toContainText("after-42");
});

// The terminal's card is 80 columns wide (project.css): a window's height is what resizes it.
test("a resize reaches the shell", async ({ page }) => {
  await openShell(page);
  await printInShell(page, "tall", "process.stdout.rows");
  const rows = terminal(page).locator(".xterm-rows");
  await expect(rows).toContainText(/tall-\d+/);
  const tall = Number(/tall-(\d+)/.exec((await rows.textContent())!)![1]);
  await page.setViewportSize({ width: 1920, height: 700 });
  // Again until the latest print is shorter: the resize reaches the shell a moment later.
  await expect(async () => {
    await printInShell(page, "short", "process.stdout.rows");
    await expect(rows).toContainText(/short-\d+/);
    const short = Number([...(await rows.textContent())!.matchAll(/short-(\d+)/g)].at(-1)![1]);
    expect(short).toBeLessThan(tall);
  }).toPass();
});

test("git starts a repository, and lists its new file", async ({ page }) => {
  writeFileSync(join(await openProject(page), "notes.txt"), "a line\n");
  await page.getByRole("button", { name: "Initialize one…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Yes" }).click();
  await expect(page.getByRole("region", { name: "Terminal pane" })).toContainText("notes.txt");
});

test("a file written beside the IDE shows in git's list, no reload", async ({ page }) => {
  const project = await openProject(page, (folder) => {
    execFileSync("git", ["init"], { cwd: folder });
    writeFileSync(join(folder, "early.txt"), "a line\n");
  });
  const pane = page.getByRole("region", { name: "Terminal pane" });
  await expect(pane).toContainText("early.txt");
  // Written again until it shows: nothing says when the watch has started.
  await expect(async () => {
    writeFileSync(join(project, "late.txt"), "a line\n");
    await expect(pane).toContainText("late.txt", { timeout: 2000 });
  }).toPass();
});

test.describe("in another OS's browser", () => {
  const other = process.platform === "win32" ? "X11; Linux x86_64" : "Windows NT 10.0; Win64; x64";
  test.use({ userAgent: `Mozilla/5.0 (${other})`, permissions: ["clipboard-read", "clipboard-write"] });
  test("a file's absolute path is the server's, and its menu opens nothing on the server's desktop", async ({
    page,
  }) => {
    const project = await openProject(page, (folder) => writeFileSync(join(folder, "notes.txt"), "a line\n"));
    await page.locator(".search-tree .section-row", { hasText: "notes.txt" }).click({ button: "right" });
    const items = page.getByRole("menu", { name: "Row actions" }).getByRole("menuitem");
    await expect(items.filter({ hasText: /Show in|Open with|Quick Look/ })).toHaveCount(0);
    await items.filter({ hasText: "Copy absolute path" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(join(project, "notes.txt"));
  });
});

test("a slow watch doesn't hold the tab's other calls", async ({ page }) => {
  test.skip(process.platform !== "linux", "only inotify watches a tree folder by folder");
  const watching = new Promise<void>((resolve) =>
    page.on("websocket", (socket) =>
      socket.on("framesent", ({ payload }) => JSON.parse(String(payload)).command === "watch" && resolve()),
    ),
  );
  await openProject(page, (project) => {
    for (let folder = 0; folder < 20_000; folder++) {
      mkdirSync(join(project, `${folder % 100}`, `${folder}`), { recursive: true });
    }
  });
  await watching;
  // A quick call right after it: held until the watch had walked the tree (over 700ms) when the watch ran inline.
  const answeredAfter = await page.evaluate(async () => {
    const start = performance.now();
    const tauri = window as unknown as { __TAURI_INTERNALS__: { invoke(command: string): Promise<unknown> } };
    await tauri.__TAURI_INTERNALS__.invoke("default_shell");
    return performance.now() - start;
  });
  expect(answeredAfter).toBeLessThan(200);
});
