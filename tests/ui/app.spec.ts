/* The project window on the Vite dev server, the Rust side mocked (mock-tauri.ts). */

import { resolve } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Note } from "../../src/ipc/notes.ts";
import type { Scenario } from "./mock-tauri.ts";

const mock = `/@fs/${resolve(import.meta.dirname, "mock-tauri.ts").replaceAll("\\", "/")}`;
const [alpha, beta, gamma] = ["C:/work/alpha", "C:/work/beta", "C:/work/gamma"];
const file = `${alpha}/src/main.ts`;
const status = "call_git_status";

/* Module scripts run in document order, so the mock, put in <head>, is in place before main.tsx renders. */
async function launch(page: Page, scenario: Scenario, storage: Record<string, string> = {}) {
  await page.addInitScript(
    ([scenario, storage]) => {
      window.scenario = scenario;
      for (const [key, value] of Object.entries(storage)) {
        localStorage.setItem(key, value);
      }
    },
    [scenario, storage] as const,
  );
  await page.route("/", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: (await response.text()).replace("</head>", `<script type="module" src="${mock}"></script></head>`),
    });
  });
  await page.goto("/");
  // The window's projects arrive by `window_projects`; until one is current, nothing listens for keys.
  const firstShown = scenario.windowFile ? ".file-window" : ".project-tab[aria-current=page]";
  await expect(page.locator(scenario.listed ? ".panel" : firstShown)).toBeVisible();
}

const calls = (page: Page, command: string) =>
  page.evaluate((name) => window.calls.filter(({ cmd }) => cmd === name).map(({ args }) => args), command);
/* A shown shell tells its display once attached, then once its view's size settled (200 ms): no resize is on its way. */
const waitForSettledShell = (page: Page) =>
  expect.poll(async () => (await calls(page, "show_terminal_display")).length).toBeGreaterThan(1);
const openSettings = async (page: Page) => {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("menuitem", { name: "Settings…" }).click();
};
const gitCalls = (page: Page) => page.evaluate(() => window.calls.filter(({ cmd }) => cmd.startsWith("call_git_")));
const stagings = async (page: Page) =>
  (await gitCalls(page)).flatMap(({ cmd, args }) =>
    ["call_git_add", "call_git_reset"].includes(cmd) ? [[cmd, args.path]] : [],
  );
// The sidebar's projects: the window is wide enough for the sidebar.
const tab = (page: Page, name: string) => page.locator(".panes:not([inert]) .sidebar-project .name", { hasText: name });
const showSidebarTab = (page: Page, name: string) =>
  page.locator(".panes:not([inert])").getByRole("tab", { name, exact: true }).click();
const searchRows = (page: Page) => page.locator(".panes:not([inert]) .search-tree .section-row");
const searchTree = (page: Page) => page.locator(".panes:not([inert]) .search-tree");
const searchBar = (page: Page) => page.locator(".panes:not([inert])").getByRole("combobox", { name: "Search" });
const commandLine = (page: Page) => page.locator(".panes:not([inert]) .search-pane .command-line");
const preview = (page: Page) => page.getByRole("region", { name: "Preview" }).locator(".cm-content");
const caretEntries = (page: Page): Promise<{ path: string; line: number; column: number }[]> =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{"entries":[]}').entries, `caret-history:${alpha}`);

test("the scroll thumb drags and a track press jumps, both moving scrollTop", async ({ page }) => {
  await launch(page, { projects: [alpha], files: { [file]: "line\n".repeat(1000) } }, { [`last-file:${alpha}`]: file });
  const scroller = page.locator(".cm-scroller");
  const thumb = page.locator(".cm-scroll-thumb");
  // Pointer movement × (scrollable height / thumb travel) = scroll movement, as editor.tsx's scrollThumb.
  const thumbHeight = await thumb.evaluate((element: HTMLElement) => element.offsetHeight);
  const ratio = await scroller.evaluate(
    ({ scrollHeight, clientHeight }, thumbHeight) => (scrollHeight - clientHeight) / (clientHeight - thumbHeight),
    thumbHeight,
  );
  // Within one pointer pixel: Chromium rounds the pointer's position.
  const expectScrollTop = async (expected: number) =>
    expect(Math.abs((await scroller.evaluate((element) => element.scrollTop)) - expected)).toBeLessThanOrEqual(ratio);
  const start = (await thumb.boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2 + 100);
  await page.mouse.up();
  await expectScrollTop(100 * ratio);
  const track = (await page.locator(".cm-scroll-track").boundingBox())!;
  await page.mouse.click(track.x + track.width / 2, track.y + track.height / 2);
  await expectScrollTop((track.height / 2 - start.height / 2) * ratio);
});

test("past 2012 px the minimap is a card of 100 px beside the editor's, which keeps its width", async ({ page }) => {
  await launch(page, { projects: [alpha], files: { [file]: "line\n".repeat(1000) } }, { [`last-file:${alpha}`]: file });
  const [editing, minimap] = [page.locator(".editing"), page.getByRole("region", { name: "Minimap" })];
  // Past the text: setViewportSize sets the screen too, so at 1904 px the font is FHD's 12 px.
  const past = async () =>
    (await editing.boundingBox())!.width - (await page.locator(".cm-content").boundingBox())!.width;
  await page.setViewportSize({ width: 1904, height: 1080 });
  await expect(minimap).toBeHidden();
  await expect(page.locator(".cm-minimap")).toHaveCount(0);
  const narrow = await past();
  await page.setViewportSize({ width: 2100, height: 1080 });
  await expect(minimap.locator(".cm-minimap canvas")).toBeVisible();
  expect(await past()).toBe(narrow);
  const [card, map] = [(await editing.boundingBox())!, (await minimap.boundingBox())!];
  expect(map.width).toBe(102);
  expect(map.x).toBeGreaterThan(card.x + card.width);
});

test("stacked on half a 2K screen, the minimap stands beside the editor and the notes card is gone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1400 });
  await launch(page, { projects: [alpha], files: { [file]: "line\n".repeat(1000) } }, { [`last-file:${alpha}`]: file });
  const [editing, minimap] = [page.locator(".editing"), page.getByRole("region", { name: "Minimap" })];
  await expect(minimap.locator(".cm-minimap canvas")).toBeVisible();
  expect((await minimap.boundingBox())!.x).toBeGreaterThan((await editing.boundingBox())!.x);
  await expect(page.locator(".notes")).toBeHidden();
});

test("past 2012 px the minimap's card stands from the start with no file, so the first file doesn't move the editor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2100, height: 1080 });
  await launch(page, { projects: [alpha], files: { [file]: "one\n" } });
  const [editing, minimap] = [page.locator(".editing"), page.getByRole("region", { name: "Minimap" })];
  await expect(searchRows(page)).toHaveText(["▸src"]);
  await expect(minimap).toBeVisible();
  const before = await editing.boundingBox();
  await searchRows(page).first().click();
  await searchRows(page).nth(1).dblclick();
  await expect(minimap.locator(".cm-minimap canvas")).toBeVisible();
  expect(await editing.boundingBox()).toEqual(before);
});

test("the minimap draws a file with nothing to scroll too", async ({ page }) => {
  await page.setViewportSize({ width: 2100, height: 1080 });
  await launch(page, { projects: [alpha], files: { [file]: "line\n".repeat(10) } }, { [`last-file:${alpha}`]: file });
  await expect(page.locator(".minimap .cm-minimap canvas")).toBeVisible();
});

test("the minimap: a press scrolls there, a change mark on it still scrolls to its line", async ({ page }) => {
  await page.setViewportSize({ width: 2100, height: 1080 });
  const diff = `call_git_diff_base ${file}`;
  await launch(
    page,
    { projects: [alpha], files: { [file]: "line\n".repeat(1000) }, stdout: { [diff]: ["@@ -700 +700 @@"] } },
    { [`last-file:${alpha}`]: file },
  );
  const scroller = page.locator(".cm-scroller");
  const minimap = (await page.locator(".cm-minimap canvas").boundingBox())!;
  await page.mouse.click(minimap.x + 20, minimap.y + minimap.height / 2);
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const changed = page.locator(".cm-lineNumbers .cm-changed");
  await page.locator(".cm-minimap .cm-scroll-mark").click();
  await expect(changed).toHaveText(["700"]);
  await expect(changed).toBeInViewport();
});

test("switching tabs keeps the hidden project mounted: no second shell, none killed", async ({ page }) => {
  await launch(page, { projects: [alpha, beta] });
  await page.locator(".panes:not([inert])").getByText("Click to open Terminal").click();
  await expect.poll(() => calls(page, "open_terminal")).toHaveLength(1);
  await tab(page, "beta").click();
  await tab(page, "alpha").click();
  await expect(page.locator(".project-tab[aria-current=page] .name")).toHaveText("alpha");
  expect(await calls(page, "open_terminal")).toHaveLength(1);
  expect(await calls(page, "kill_terminal")).toHaveLength(0);
  await expect(page.locator(".xterm")).toHaveCount(1);
});

test("an opened shell takes the keys; back to a project by its top bar tab, its focus comes back", async ({ page }) => {
  await launch(page, { projects: [alpha, beta] });
  const textarea = page.locator(".panes:not([inert]) .layer:not([hidden]) .xterm-helper-textarea");
  const topBarTab = (name: string) => page.locator(".topbar .project-tab .name", { hasText: name });
  await page.locator(".panes:not([inert])").getByText("Click to open Terminal").click();
  await expect(textarea).toBeFocused();
  await page.locator(".panes:not([inert]) .sidebar-project-row", { hasText: "alpha" }).hover();
  await page.locator(".panes:not([inert])").getByRole("button", { name: "New shell" }).click();
  await expect.poll(() => calls(page, "open_terminal")).toHaveLength(2);
  await expect(textarea).toBeFocused();
  await topBarTab("beta").click();
  await topBarTab("alpha").click();
  await expect(textarea).toBeFocused();
});

test("a shell tab's × kills its shell; closing the project only detaches the rest", async ({ page }) => {
  await launch(page, { projects: [alpha, beta] });
  const panes = page.locator(".panes:not([inert])");
  await panes.getByText("Click to open Terminal").click();
  await panes.locator(".sidebar-project-row", { hasText: "alpha" }).hover();
  await panes.getByRole("button", { name: "New shell" }).click();
  await expect.poll(() => calls(page, "open_terminal")).toHaveLength(2);
  await panes.locator(".tab button[aria-label^=Close]").first().click();
  await expect.poll(() => calls(page, "kill_terminal")).toEqual([{ id: "t1" }]);
  await expect(panes.getByRole("tablist", { name: "Shells of alpha" }).getByRole("tab")).toHaveCount(1);
  await page.getByRole("button", { name: "Close alpha" }).click();
  await expect.poll(() => calls(page, "close_project")).toEqual([{ path: alpha }]);
  expect(await calls(page, "kill_terminal")).toHaveLength(1);
});

test("a shell that exits closes its tab, nothing killed; the last one leaves a fresh tab", async ({ page }) => {
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7", "t8"] } });
  const panes = page.locator(".panes:not([inert])");
  const shellTabs = panes.getByRole("tablist", { name: "Shells" }).getByRole("tab");
  await expect.poll(() => calls(page, "attach_terminal")).toHaveLength(2);
  await page.evaluate(() => window.exitTerminal("t7"));
  await expect(shellTabs).toHaveCount(1);
  await expect(panes.locator(".layer:not([hidden]) .xterm-rows")).toContainText("shell t8");
  await page.evaluate(() => window.exitTerminal("t8"));
  await expect(panes.getByText("Click to open Terminal")).toBeVisible();
  expect(await calls(page, "kill_terminal")).toHaveLength(0);
});

test("a shell whose core stayed unreachable shows Reconnect, which asks Rust to try again", async ({ page }) => {
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7"] } });
  const panes = page.locator(".panes:not([inert])");
  await expect(panes.locator(".layer:not([hidden]) .xterm-rows")).toContainText("shell t7");
  await page.evaluate(() => window.giveUpReconnecting("t7"));
  await expect(panes.getByText("herdr-core unreachable: stopped trying")).toBeVisible();
  await panes.getByRole("button", { name: "Reconnect" }).click();
  await expect.poll(() => calls(page, "reconnect_terminals")).toHaveLength(1);
  await expect(panes.getByRole("button", { name: "Reconnect" })).toHaveCount(0);
});

test("a shell's marked commands list beside it, newest last, and again after a reload; ⎘ pastes one, Ctrl+↑ scrolls to it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7"] } });
  const panes = page.locator(".panes:not([inert])");
  const commands = panes.getByRole("region", { name: "Commands" });
  await expect(commands).toContainText("The shell's commands show here");
  const prompt = "\x1b]133;D;0\x07\x1b]7;file:///C:/work/my%20app\x07\x1b]133;A\x07\r\nPS> \x1b]133;B\x07";
  await page.evaluate((prompt) => window.printTerminal("t7", prompt), prompt);
  for (const [line, output, exit] of [
    ["npm test", "1 failed", 1],
    ["git status", "clean", 0],
  ] as const) {
    await page.evaluate(
      ([line, output, prompt]) => window.printTerminal("t7", `${line}\r\n${output}${prompt}`),
      [line, output, prompt.replace(";D;0", `;D;${exit}`)],
    );
  }
  const rows = commands.getByRole("listitem");
  await expect(rows).toHaveText([/^✗ 1npm test\s*my app/, /^✓git status\s*my app/]);
  await rows.last().hover();
  await rows.last().getByRole("button", { name: "Paste git status to the shell" }).click();
  await expect.poll(() => calls(page, "write_terminal")).toContainEqual({ id: "t7", data: "git status" });
  await page.evaluate(() => window.printTerminal("t7", "\r\nout".repeat(80)));
  await page.locator(".xterm-helper-textarea").press("Control+ArrowUp");
  await expect(panes.locator(".xterm-rows > div").first()).toHaveText(/^PS> git status/);
  await page.reload();
  await expect(rows).toHaveText([/^✗ 1npm test\s*my app/, /^✓git status\s*my app/]);
});

test("the commands card stacks commands over snippets over bookmarks; a drag on a line sizes the section over it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7"] } });
  const panes = page.locator(".panes:not([inert])");
  const sections = panes.locator(".notes > section");
  await expect(sections.locator(".pane-header")).toHaveText(["Commands", "Snippets+", "Bookmarks+"]);
  await panes
    .locator(".notes-split")
    .first()
    .dragTo(sections.first(), { targetPosition: { x: 10, y: 119 } }); // counted from inside the card's 1px border
  await expect.poll(async () => Math.round((await sections.first().boundingBox())!.height)).toBe(120);
});

test("snippets copy on a click; the user adds, edits and removes one, and sees the agent's", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await launch(page, {
    projects: [alpha],
    terminals: { [alpha]: ["t7"] },
    notes: { snippets: [{ id: "s1", text: "npm run local-release", title: "release" }] },
  });
  const snippets = page.locator(".panes:not([inert])").getByRole("region", { name: "Snippets" });
  await snippets.getByRole("button", { name: /^release/ }).click();
  await expect(snippets.getByText("Copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("npm run local-release");
  await snippets.getByRole("button", { name: "Add to Snippets" }).click();
  await snippets.getByRole("textbox", { name: "text" }).fill("git status");
  await snippets.getByRole("textbox", { name: "text" }).press("Control+Enter");
  await expect(snippets.getByRole("listitem")).toHaveText([/release/, /git status/]);
  await snippets.getByRole("listitem").last().hover();
  await snippets.getByRole("button", { name: "Edit git status" }).click();
  await snippets.getByRole("textbox", { name: "title" }).fill("status");
  await snippets.getByRole("button", { name: "Save" }).click();
  await expect(snippets.getByRole("listitem")).toHaveText([/release/, /status/]);
  await snippets.getByRole("listitem").first().hover();
  await snippets.getByRole("button", { name: "Remove release" }).click();
  await expect(snippets.getByRole("listitem")).toHaveText([/status/]);
  await page.evaluate(
    (alpha) => window.agentEditsNotes(alpha, "snippets", { operation: "add", fields: { text: "cargo test" } }),
    alpha,
  );
  await expect(snippets.getByRole("listitem")).toHaveText([/status/, /cargo test/]);
});

test("a snippet's form: Shift+Enter adds a line, Enter saves, Cancel and Esc leave the list as it was", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await launch(page, {
    projects: [alpha],
    terminals: { [alpha]: ["t7"] },
    notes: {
      snippets: [
        { id: "s1", text: "git status", title: "status" },
        { id: "s2", text: "ls" },
      ],
    },
  });
  const snippets = page.locator(".panes:not([inert])").getByRole("region", { name: "Snippets" });
  const chips = snippets.getByRole("listitem");
  const text = snippets.getByRole("textbox", { name: "text" });
  await expect(chips).toHaveCount(2);
  const [first, second] = [(await chips.first().boundingBox())!, (await chips.last().boundingBox())!];
  expect(second.x).toBeGreaterThan(first.x + first.width);
  await snippets.getByRole("button", { name: "Add to Snippets" }).click();
  await expect(text).toBeFocused();
  await text.press("Enter");
  await expect(text).toBeVisible();
  await page.keyboard.type("git fetch");
  await text.press("Shift+Enter");
  await page.keyboard.type("git rebase");
  await text.press("Enter");
  await expect(text).toHaveCount(0);
  await expect(chips).toHaveText([/status/, /ls/, /git fetch\s*git rebase/]);
  for (const cancel of [() => snippets.getByRole("button", { name: "Cancel" }).click(), () => text.press("Escape")]) {
    await snippets.getByRole("button", { name: "Edit status" }).click();
    await text.fill("changed");
    await cancel();
    await expect(text).toHaveCount(0);
    await expect(chips.first()).toContainText("git status");
  }
});

test("a snippet copies where the page may not write the clipboard itself; a copy that fails says so on it alone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await launch(page, {
    projects: [alpha],
    terminals: { [alpha]: ["t7"] },
    notes: { snippets: [{ id: "s1", text: "npm run local-release", title: "release" }] },
  });
  await page.evaluate(() => {
    navigator.clipboard.writeText = () =>
      Promise.reject(new DOMException("Document is not focused.", "NotAllowedError"));
  });
  const snippets = page.locator(".panes:not([inert])").getByRole("region", { name: "Snippets" });
  await snippets.getByRole("button", { name: "release" }).first().click();
  await expect(snippets.getByText("Copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("npm run local-release");
  await expect(snippets.getByText("Copied")).toHaveCount(0);
  await page.evaluate(() => {
    document.execCommand = () => false;
  });
  await snippets.getByRole("button", { name: "release" }).first().click();
  await expect(snippets.getByText("Not copied")).toBeVisible();
  await expect(snippets.getByText("Not copied")).toHaveCount(0);
  await expect(snippets.locator(".notes-error")).toHaveCount(0);
});

test("a list that couldn't be read drops its error once it can", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7"] }, failedNoteReads: 2 });
  const snippets = page.locator(".panes:not([inert])").getByRole("region", { name: "Snippets" });
  await expect(snippets.getByText("the notes file is busy")).toBeVisible();
  await page.evaluate(
    (alpha) => window.agentEditsNotes(alpha, "snippets", { operation: "add", fields: { text: "cargo test" } }),
    alpha,
  );
  await expect(snippets.getByRole("listitem")).toHaveText([/cargo test/]);
  await expect(snippets.getByText("the notes file is busy")).toHaveCount(0);
});

test("a note shows its title, cut after two lines, over what it holds, cut after one", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  const long = "docker run --rm --volume ide-linux-target:/target ".repeat(3).trim();
  await launch(page, {
    projects: [alpha],
    terminals: { [alpha]: ["t7"] },
    notes: {
      snippets: [
        { id: "s1", text: long, title: "build" },
        { id: "s2", text: "git fetch\ngit status" },
        { id: "s3", text: "cargo test" },
        { id: "s4", text: long },
      ],
      bookmarks: [
        { id: "b1", target: "src/a.ts:2" },
        { id: "b2", target: "https://example.com/docs/", title: "the docs" },
      ],
    },
  });
  const panes = page.locator(".panes:not([inert])");
  const lines = (name: string) =>
    panes
      .getByRole("region", { name })
      .locator(".note")
      .evaluateAll((notes) => notes.map((note) => [...note.children].map((line) => line.textContent)));
  await expect
    .poll(() => lines("Snippets"))
    .toEqual([["build", long], ["git fetch", "git status"], ["cargo test"], [long]]);
  expect(await lines("Bookmarks")).toEqual([
    ["a.ts:2", "src/a.ts:2"],
    ["the docs", "https://example.com/docs/"],
  ]);
  const height = async (line: Locator) => (await line.boundingBox())!.height;
  expect(await height(panes.locator(".note-context").first())).toBe(16);
  expect(await height(panes.locator(".note-title", { hasText: "docker run" }))).toBe(40);
});

test("a bookmark opens its file at its line in the editor, or its URL in the browser", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  const bookmarks: Note[] = [
    { id: "b1", target: "src/a.ts:2", title: "a" },
    { id: "b2", target: "https://example.com/docs" },
  ];
  await launch(page, {
    projects: [alpha],
    terminals: { [alpha]: ["t7"] },
    files: { [`${alpha}/src/a.ts`]: "one\ntwo\n" },
    notes: { bookmarks },
  });
  const list = page.locator(".panes:not([inert])").getByRole("region", { name: "Bookmarks" });
  await list.getByRole("button", { name: "src/a.ts:2" }).click();
  await expect
    .poll(() => calls(page, "read_file"))
    .toContainEqual(expect.objectContaining({ path: `${alpha}/src/a.ts` }));
  await expect(page.locator(".cm-activeLine")).toHaveText("two");
  await list.getByRole("button", { name: "https://example.com/docs" }).click();
  await expect.poll(() => calls(page, "open_url")).toEqual([{ url: "https://example.com/docs" }]);
});

test("a shell running Claude shows its tasks in the commands' place; a glyph steps a task; the tasks go with the shell", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await launch(page, {
    projects: [alpha],
    terminals: { [alpha]: [{ id: "t7", checkout: alpha, key: "k7" }] },
    notes: { "tasks/k7": [{ id: "x1", text: "write tests", state: "in_progress" }] },
  });
  const panes = page.locator(".panes:not([inert])");
  await expect(panes.getByRole("region", { name: "Commands" })).toBeVisible();
  await page.evaluate(() => window.reportStatus("t7", "claude-code"));
  const tasks = panes.getByRole("region", { name: "Tasks" });
  await expect(tasks.getByRole("listitem")).toHaveText(["◐write testsin progress✎×"]);
  await tasks.getByRole("button", { name: "write tests: in progress" }).click();
  await expect(tasks.getByRole("button", { name: "write tests: done" })).toHaveText("●");
  await page.evaluate(() => window.reportStatus("t7", null));
  await expect(panes.getByRole("region", { name: "Commands" })).toBeVisible();
  await page.evaluate(() => window.exitTerminal("t7"));
  await expect.poll(() => calls(page, "forget_notes")).toEqual([{ project: alpha, list: "tasks/k7" }]);
});

test("Claude finishing and needing input each sound once; a reattached shell's first status doesn't", async ({
  page,
}) => {
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = async function () {
      document.documentElement.dataset.played = `${document.documentElement.dataset.played ?? ""} ${this.src.split("/").at(-1)}`;
    };
  });
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7"] } });
  await expect.poll(() => calls(page, "attach_terminal")).toHaveLength(1);
  await page.evaluate(() => {
    for (const state of ["blocked", "working", "blocked", "blocked", "working", "idle", "idle"]) {
      window.reportStatus("t7", "claude-code", state);
    }
  });
  await expect(page.locator("html")).toHaveAttribute("data-played", " needs-input.mp3 finished.mp3");
});

test("each new shell gets its own key for its agent's endpoint", async ({ page }) => {
  await launch(page, { projects: [alpha] });
  const panes = page.locator(".panes:not([inert])");
  await panes.getByText("Click to open Terminal").click();
  await panes.locator(".sidebar-project-row", { hasText: "alpha" }).hover();
  await panes.getByRole("button", { name: "New shell" }).click();
  await expect.poll(() => calls(page, "open_terminal")).toHaveLength(2);
  const [first, second] = (await calls(page, "open_terminal")).map((args) => args.shellKey);
  expect(first).toMatch(/^[0-9a-f-]{36}$/);
  expect(second).not.toBe(first);
});

test("the scrollbar and its marks stand 8 px past the 80th column, at the card's edge", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7"] } });
  const panes = page.locator(".panes:not([inert])");
  const box = async (selector: string) => (await panes.locator(selector).first().boundingBox())!;
  const gaps = async () => {
    const [screen, ruler, terminal] = [
      await box(".xterm-screen"),
      await box(".xterm-decoration-overview-ruler"),
      await box(".terminal"),
    ];
    return [ruler.x - screen.x - screen.width, terminal.x + terminal.width - ruler.x - ruler.width].map(Math.round);
  };
  await expect.poll(gaps).toEqual([8, 0]);
});

test("an emoji takes two cells, as programs count it: a redraw after one lands in place", async ({ page }) => {
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7"] } });
  await waitForSettledShell(page);
  await page.evaluate(() => window.printTerminal("t7", "\x1b[2J\x1b[H🤖 Opus 5.5\x1b[1;11H6"));
  const row = page.locator(".panes:not([inert]) .xterm-rows > div").first();
  // Fails now and then on CI only, the old text still drawn: the places tell whether the screen was out of view.
  await expect(row)
    .toHaveText(/^🤖 Opus 5\.6\s*$/)
    .catch(async (error: Error) => {
      const places = await row.evaluate((element) => {
        const screen = element.closest<HTMLElement>(".xterm-screen")!;
        const [host, drawn, first] = [screen.closest(".terminal")!, screen, element].map((shown) =>
          shown.getBoundingClientRect(),
        );
        return { host, drawn, first, transform: screen.style.transform, rows: element.parentElement!.children.length };
      });
      throw new Error(`${error.message}\n${JSON.stringify(places)}`);
    });
});

test("a shell with one line still draws after its window shrinks past that line", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1100 });
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7"] } });
  await waitForSettledShell(page);
  const resized = (await calls(page, "resize_terminal")).length;
  await page.setViewportSize({ width: 1600, height: 600 });
  await expect.poll(async () => (await calls(page, "resize_terminal")).length).toBeGreaterThan(resized);
  await page.evaluate(() => window.printTerminal("t7", " drawn"));
  const line = page.locator(".panes:not([inert]) .xterm-rows > div").first();
  await expect(line).toHaveText("shell t7 drawn");
  await expect(line).toBeInViewport();
});

/* A shell scrolled past its screen, its window then made taller: its top row, and that row's text before. */
async function growTerminal(page: Page) {
  await page.setViewportSize({ width: 1600, height: 700 });
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7"] } });
  await waitForSettledShell(page);
  await page.evaluate(() =>
    window.printTerminal("t7", Array.from({ length: 100 }, (_, index) => `line ${index}`).join("\r\n")),
  );
  const rows = page.locator(".panes:not([inert]) .xterm-rows > div");
  await expect(rows.filter({ hasText: "line 99" })).toBeVisible();
  const top = rows.first();
  const [before, count] = [(await top.textContent())!, await rows.count()];
  await page.setViewportSize({ width: 1600, height: 1100 });
  await expect.poll(() => rows.count()).toBeGreaterThan(count);
  return { top, before };
}

test("on Windows more rows add blank ones under the screen, as ConPTY does: no line comes back from scrollback", async ({
  page,
}) => {
  const { top, before } = await growTerminal(page);
  await expect(top).toHaveText(before);
});

test.describe("on Linux", () => {
  test.use({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)" });
  test("more rows bring lines back from scrollback", async ({ page }) => {
    const { top, before } = await growTerminal(page);
    await expect(top).not.toHaveText(before);
  });
  test("Files hints apt's packages for the programs not on PATH", async ({ page }) => {
    await launch(page, { projects: [alpha], notOnPath: ["fd", "fzf"] });
    await searchBar(page).fill("main");
    await expect(page.locator(".search-pane .install code")).toHaveText([
      "sudo apt install fd-find",
      "sudo apt install fzf",
    ]);
  });
  test("a row's absolute path keeps its slashes, and nothing opens on the desktop", async ({ page }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await launch(page, { projects: ["/work/alpha"], files: { "/work/alpha/README.md": "# alpha\n" } });
    await searchRows(page).filter({ hasText: "README.md" }).click({ button: "right" });
    const items = page.getByRole("menu", { name: "Row actions" }).getByRole("menuitem");
    await expect(items).toHaveText([
      "OpenEnter",
      "Copy name",
      "Copy path",
      "Copy absolute path",
      "Open terminal here",
      "File history",
      "New file…",
      "New folder…",
      "Rename…",
      "Delete…",
    ]);
    await items.filter({ hasText: "Copy absolute path" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("/work/alpha/README.md");
  });
});

test.describe("right-click menus", () => {
  test.beforeEach(({ page }) => page.context().grantPermissions(["clipboard-read", "clipboard-write"]));
  const openAlpha = (page: Page) =>
    launch(page, { projects: [alpha], files: { [file]: "first\n" } }, { [`last-file:${alpha}`]: file });

  test("the editor's selects, cuts and pastes", async ({ page }) => {
    await openAlpha(page);
    const text = page.locator(".cm-content").first();
    const menu = page.getByRole("menu", { name: "Editor actions" });
    const pick = async (label: string) => {
      await text
        .locator(".cm-line")
        .first()
        .click({ button: "right", position: { x: 10, y: 8 } });
      await menu.getByRole("menuitem", { name: label }).click();
      await expect(menu).toHaveCount(0);
    };
    await pick("Select all");
    await pick("Cut");
    await expect(text).toHaveText("");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("first");
    await pick("Paste");
    await expect(text).toContainText("first");
  });
  test("a text field's pastes where the caret is, heard as typed", async ({ page }) => {
    await openAlpha(page);
    await page.evaluate(() => navigator.clipboard.writeText("README"));
    await page.keyboard.press("Control+Shift+KeyN");
    const field = searchBar(page);
    await field.click({ button: "right" });
    await page.getByRole("menu", { name: "Text actions" }).getByRole("menuitem", { name: "Paste" }).click();
    await expect(field).toHaveValue("README");
  });
  test("one opened at the window's corner stays inside it", async ({ page }) => {
    await openAlpha(page);
    const row = page.locator(".panes:not([inert]) .sidebar-project-row");
    await row.dispatchEvent("contextmenu", { clientX: 5000, clientY: 5000 });
    const menu = page.getByRole("menu", { name: "alpha actions" });
    await expect(menu.getByRole("menuitem", { name: "New shell" })).toBeVisible();
    const box = (await menu.boundingBox())!;
    const { width, height } = page.viewportSize()!;
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThanOrEqual(height);
  });
});

test("the projects list moves the keys: a shell's row to that shell, a project's row to the editor", async ({
  page,
}) => {
  await launch(
    page,
    { projects: [alpha], terminals: { [alpha]: ["t7", "t8"] }, files: { [file]: "line\n" } },
    { [`last-file:${alpha}`]: file },
  );
  const panes = page.locator(".panes:not([inert])");
  await expect(page.locator(".cm-content")).toBeVisible();
  await panes.getByRole("tablist", { name: "Shells of alpha" }).getByRole("tab").nth(1).click();
  await expect(panes.locator('[data-shell="t8"] .xterm-helper-textarea')).toBeFocused();
  await panes.locator(".sidebar-project", { hasText: "alpha" }).click();
  await expect(page.locator(".cm-content")).toBeFocused();
});

test("herdr-core's shells come back as tabs, reattached at the view's size: none opens", async ({ page }) => {
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7", "t8"] } });
  const panes = page.locator(".panes:not([inert])");
  await expect(panes.locator(".layer:not([hidden]) .xterm-rows")).toContainText("shell t7");
  await expect.poll(() => calls(page, "attach_terminal")).toMatchObject([{ id: "t7", cols: 80 }, { id: "t8" }]);
  const [shown, hidden] = await calls(page, "attach_terminal");
  expect(hidden?.rows).toBe(shown?.rows);
  expect(shown?.rows).toBeGreaterThan(24);
  await panes.getByRole("tablist", { name: "Shells" }).getByRole("tab").nth(1).click();
  await expect(panes.locator(".layer:not([hidden]) .xterm-rows")).toContainText("shell t8");
  expect(await calls(page, "open_terminal")).toHaveLength(0);
});

test("a window resize mid-drag doesn't reach the shell: its size goes once, 200 ms after the last tick", async ({
  page,
}) => {
  // The clock runs with the machine's until it's paused: then the debounce runs on the test's time only.
  await page.clock.install();
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7"] } });
  const terminal = page.locator(".panes:not([inert]) .layer:not([hidden]) .terminal:not(.xterm)");
  await expect(terminal.locator(".xterm-rows")).toContainText("shell t7");
  await page.clock.pauseAt(Date.now() + 60_000);
  /* A tick is over once a ResizeObserver of the test's own has seen it: the terminal's is called in the same step. Its
     box alone isn't enough, reading it lays the page out before the observers are called. */
  const seen = () => terminal.evaluate((host) => Number(host.dataset.resizesSeen));
  await terminal.evaluate((host) => {
    host.dataset.resizesSeen = "-1";
    new ResizeObserver(() => (host.dataset.resizesSeen = String(Number(host.dataset.resizesSeen) + 1))).observe(host);
  });
  await expect.poll(seen).toBe(0);
  const tick = async (height: number) => {
    const before = await seen();
    await page.setViewportSize({ width: 1600, height });
    await expect.poll(seen).toBeGreaterThan(before);
  };
  await tick(900);
  await page.clock.runFor(200);
  const first = await calls(page, "resize_terminal");
  const settled = first.length;
  for (const height of [880, 860, 840, 820]) {
    await tick(height);
    await page.clock.runFor(100);
  }
  expect(await calls(page, "resize_terminal")).toHaveLength(settled);
  await page.clock.runFor(100);
  await expect.poll(() => calls(page, "resize_terminal")).toHaveLength(settled + 1);
  const [last, before] = [(await calls(page, "resize_terminal")).at(-1)!, first.at(-1)!];
  expect(last).toMatchObject({ id: "t7" });
  expect(last.rows as number).toBeLessThan(before.rows as number);
});

test("a shell another window is using draws at that window's size, its last rows shown, until it's focused here", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7"] } });
  const terminal = page.locator(".panes:not([inert]) .layer:not([hidden]) .terminal:not(.xterm)");
  const rows = terminal.locator(".xterm-rows > div");
  await expect(terminal.locator(".xterm-rows")).toContainText("shell t7");
  await waitForSettledShell(page);
  await page.locator(".xterm-helper-textarea").first().blur();
  const [own, box] = [await rows.count(), (await terminal.boundingBox())!];
  const before = await calls(page, "resize_terminal");
  await page.evaluate(() => {
    window.resizeFromElsewhere("t7", 200, 90);
    window.printTerminal("t7", `${"line\r\n".repeat(100)}\x1b[6nprompt`);
  });
  await expect(rows).toHaveCount(90);
  await expect(rows.last()).toHaveText("prompt");
  await expect
    .poll(async () => {
      const last = (await rows.last().boundingBox())!;
      return last.y + last.height <= box.y + box.height && last.y > box.y + box.height / 2;
    })
    .toBe(true);
  expect(await terminal.boundingBox()).toEqual(box);
  await expect.poll(() => calls(page, "write_terminal_reply")).toEqual([{ id: "t7", data: "\x1b[90;1R" }]);
  expect(await calls(page, "write_terminal")).toEqual([]);
  expect(await calls(page, "resize_terminal")).toEqual(before);
  await page.locator(".xterm-helper-textarea").first().focus();
  await expect(rows).toHaveCount(own);
  await expect.poll(() => calls(page, "resize_terminal")).toEqual([...before, { id: "t7", cols: 80, rows: own }]);
});

test("a shell opened behind another draws its letters a cell apart once shown", async ({ page }) => {
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7", "t8"] } });
  const panes = page.locator(".panes:not([inert])");
  await panes.getByRole("tablist", { name: "Shells" }).getByRole("tab").nth(1).click();
  const rows = panes.locator(".layer:not([hidden]) .xterm-rows");
  await expect(rows).toContainText("shell t8");
  expect(Math.abs(Number.parseFloat(await rows.evaluate((element) => element.style.letterSpacing)))).toBeLessThan(1);
});

test("after a restart the shell that had the keys gets them back, its tab selected; the editor doesn't take them", async ({
  page,
}) => {
  await launch(
    page,
    { projects: [alpha], terminals: { [alpha]: ["t7", "t8"] }, files: { [file]: "line\n" } },
    { [`last-file:${alpha}`]: file, [`focused-shell:${alpha}`]: "t8" },
  );
  const shown = page.locator(".panes:not([inert]) .layer:not([hidden])[data-shell]");
  await expect(shown.locator(".xterm-rows")).toContainText("shell t8");
  await expect(page.locator(".cm-content")).toBeVisible();
  await expect(shown.locator(".xterm-helper-textarea")).toBeFocused();
  await page.locator(".cm-content").click();
  expect(await page.evaluate((key) => localStorage.getItem(key), `focused-shell:${alpha}`)).toBeNull();
});

test("herdr-core answering after the editor's file arrived: the shell still gets the keys back", async ({ page }) => {
  await launch(
    page,
    { projects: [alpha], terminals: { [alpha]: ["t7", "t8"] }, slowTerminals: true, files: { [file]: "line\n" } },
    { [`last-file:${alpha}`]: file, [`focused-shell:${alpha}`]: "t8" },
  );
  const shown = page.locator(".panes:not([inert]) .layer:not([hidden])[data-shell]");
  await expect(shown.locator(".xterm-rows")).toContainText("shell t8");
  await expect(shown.locator(".xterm-helper-textarea")).toBeFocused();
});

test("herdr-core answering once the user searches: the shell comes back selected, the keys stay in the search", async ({
  page,
}) => {
  await launch(
    page,
    { projects: [alpha], terminals: { [alpha]: ["t7", "t8"] }, slowTerminals: true, files: { [file]: "line\n" } },
    { [`last-file:${alpha}`]: file, [`focused-shell:${alpha}`]: "t8" },
  );
  await page.keyboard.press("Control+Shift+KeyF");
  await page.keyboard.type("on");
  const shown = page.locator(".panes:not([inert]) .layer:not([hidden])[data-shell]");
  await expect(shown.locator(".xterm-rows")).toContainText("shell t8");
  await page.keyboard.type("e");
  await expect(commandLine(page)).toHaveValue("call_rg one");
});

test("the tray's Terminals tab lists herdr-core's shells; Kill asks only for a shown one", async ({ page }) => {
  const listed = [
    { id: "t11", cwd: alpha, shell: "pwsh.exe", window: "project-1", started: 0 },
    { id: "t12", cwd: beta, shell: "C:/Program Files/Git/bin/bash.exe", window: null, started: 1 },
  ];
  await launch(page, { projects: [alpha, gamma], listed });
  await page.getByRole("tab", { name: "Terminals" }).click();
  await expect(page.locator(".row .path")).toHaveText(["In alpha, gamma", "Detached"]);
  await page.getByRole("button", { name: "Kill bash t12" }).click();
  await expect.poll(() => calls(page, "kill_terminal")).toEqual([{ id: "t12" }]);
  await expect(page.locator(".row")).toHaveCount(1);
  await page.getByRole("button", { name: "Kill pwsh t11" }).click();
  await page.getByRole("button", { name: "Yes" }).click();
  await expect.poll(() => calls(page, "kill_terminal")).toEqual([{ id: "t12" }, { id: "t11" }]);
  await expect(page.getByText("No terminals running.")).toBeVisible();
});

test("the tray restarts and updates herdr-core without asking: the shells keep running", async ({ page }) => {
  await launch(page, { projects: [alpha], listed: [] });
  await page.getByRole("tab", { name: "Terminals" }).click();
  await page.getByRole("button", { name: "Restart core" }).click();
  await expect.poll(() => calls(page, "restart_terminal_core")).toHaveLength(1);
  await page.getByRole("button", { name: "Update core" }).click();
  await expect(page.getByRole("status")).toHaveText("herdr-core 0.4.0 is the latest");
});

test("a downloaded update shows Restart to update in the tray; a lane change goes to Rust", async ({ page }) => {
  await launch(page, { projects: [alpha], listed: [] });
  const restart = page.getByRole("button", { name: "Restart to update" });
  await expect(restart).toBeHidden();
  await page.evaluate(() => window.emit("update-ready", "0.2.0"));
  await restart.click();
  await expect.poll(() => calls(page, "install_update")).toHaveLength(1);
  await openSettings(page);
  await page.getByRole("radio", { name: "Canary updates" }).click();
  await expect.poll(() => calls(page, "set_update_lane")).toEqual([{ lane: "canary" }]);
  await expect(page.getByRole("radio", { name: "Canary updates" })).toBeChecked();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("tab", { name: "Projects" })).toBeVisible();
});

test("the settings page shows the config.toml updates folder, none when unset", async ({ page }) => {
  await launch(page, { projects: [alpha], listed: [], updateFolder: "C:/ide-releases" });
  await openSettings(page);
  await expect(page.getByText("Update folder: C:/ide-releases")).toBeVisible();
  await launch(page, { projects: [alpha], listed: [] });
  await openSettings(page);
  await expect(page.getByText("Update folder: none")).toBeVisible();
});

test("the settings page's third-party notices come only with a built app", async ({ page }) => {
  await launch(page, { projects: [alpha], listed: [] });
  await openSettings(page);
  await page.getByText("Third-party notices").click();
  await expect(page.getByText("Only in a built app.")).toBeVisible();
});

for (const [agent, name] of [
  ["claude", "Claude Code"],
  ["agy", "Antigravity CLI"],
]) {
  test(`the settings page registers the editor tools with ${name}`, async ({ page }) => {
    await launch(page, { projects: [alpha], listed: [] });
    await openSettings(page);
    await page.getByRole("button", { name: `Add the editor tools to ${name}` }).click();
    await expect.poll(() => calls(page, "register_agent")).toEqual([{ agent }]);
    await expect(page.getByRole("button", { name: `${name} has the editor tools` })).toBeDisabled();
  });
}

test("a shell running agy shows its icon, its status and its tasks", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await launch(page, {
    projects: [alpha],
    terminals: { [alpha]: [{ id: "t7", checkout: alpha, key: "k7" }] },
  });
  await expect.poll(() => calls(page, "attach_terminal")).toHaveLength(1);
  await page.evaluate(() => window.reportStatus("t7", "antigravity", "blocked"));
  const tab = page.getByRole("tab", { name: "antigravity" });
  await expect(tab.locator("img.icon")).toHaveAttribute("src", /antigravity-original/);
  await expect(tab.getByRole("img", { name: "antigravity: needs input" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Tasks" })).toBeVisible();
});

test("a done agent turns idle once its shell has the keys, and stays so after; one needing input doesn't", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7"] } });
  await expect.poll(() => calls(page, "attach_terminal")).toHaveLength(1);
  const report = (state: string) => page.evaluate((state) => window.reportStatus("t7", "claude-code", state), state);
  const dot = page.locator(".panes:not([inert]) .pane-header .program-status");
  const keys = page.locator("[data-shell=t7] textarea");
  await keys.blur();
  await report("done");
  await expect(dot).toHaveAttribute("data-state", "done");
  await keys.focus();
  await expect(dot).toHaveAttribute("data-state", "idle");
  await keys.blur();
  await expect(dot).toHaveAttribute("data-state", "idle");
  await report("blocked");
  await keys.focus();
  await expect(dot).toHaveAttribute("data-state", "blocked");
  await report("done");
  await expect(dot).toHaveAttribute("data-state", "idle");
});

test("a selection goes to the shown agent's prompt from the editor's menu, only while one runs", async ({ page }) => {
  await launch(
    page,
    {
      projects: [alpha],
      files: { [file]: "one\ntwo\nthree\n" },
      terminals: { [alpha]: [{ id: "t7", checkout: alpha, key: "k7" }] },
    },
    { [`last-file:${alpha}`]: file },
  );
  await expect.poll(() => calls(page, "attach_terminal")).toHaveLength(1);
  const editor = page.locator(".editing .cm-content");
  await editor.click();
  await page.keyboard.press("Control+a");
  const send = page.getByRole("menuitem", { name: "Send to the agent" });
  await editor
    .locator(".cm-line")
    .first()
    .click({ button: "right", position: { x: 8, y: 8 } });
  await expect(page.getByRole("menuitem", { name: "Copy" })).toBeVisible();
  await expect(send).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.reportStatus("t7", "antigravity"));
  await page.keyboard.press("Control+a");
  await editor
    .locator(".cm-line")
    .first()
    .click({ button: "right", position: { x: 8, y: 8 } });
  await send.click();
  await expect
    .poll(async () => (await calls(page, "write_terminal")).map(({ data }) => data).join(""))
    .toContain(`${file}:1-3\r\`\`\`\rone\rtwo\rthree`);
  await expect(page.locator("[data-shell=t7] textarea")).toBeFocused();
});

test("the settings page saves a project's language server: off, its command, environment and JSON settings", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], listed: [] });
  await openSettings(page);
  const go = page.getByRole("group", { name: "go" });
  await go.getByRole("checkbox", { name: "go server on" }).uncheck();
  await go.getByRole("textbox", { name: /^Command/ }).fill("gopls\n-remote=auto");
  await go.getByRole("textbox", { name: /^Environment/ }).fill("GOWORK=off\nGOFLAGS=-mod=mod");
  await go.getByRole("textbox", { name: /^Settings/ }).fill('{"diagnosticsDelay": "5s"}');
  await go.getByRole("button", { name: "Save go server settings" }).click();
  await expect(go.getByRole("status")).toHaveText("Saved: restart the server to apply");
  expect(await calls(page, "set_language_server_settings")).toEqual([
    {
      project: alpha,
      language: "go",
      settings: {
        disabled: true,
        command: ["gopls", "-remote=auto"],
        environment: { GOWORK: "off", GOFLAGS: "-mod=mod" },
        options: { diagnosticsDelay: "5s" },
      },
    },
  ]);
  await go.getByRole("textbox", { name: /^Settings/ }).fill("{");
  await go.getByRole("button", { name: "Save go server settings" }).click();
  await expect(go.getByRole("status")).toContainText("JSON");
  expect(await calls(page, "set_language_server_settings")).toHaveLength(1);
});

test("a reopened window selects the project that was current last", async ({ page }) => {
  await launch(page, { projects: [alpha, beta, gamma] });
  await tab(page, "beta").click();
  await page.reload();
  await expect(page.locator(".project-tab[aria-current=page] .name")).toHaveText("beta");
});

test("pasting an image into a terminal sends Alt+V alone, no empty paste after it", async ({ page }) => {
  await launch(page, { projects: [alpha] });
  await page.locator(".panes:not([inert])").getByText("Click to open Terminal").click();
  await expect.poll(() => calls(page, "open_terminal")).toHaveLength(1);
  await page.locator(".xterm-helper-textarea").evaluate((textarea) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([new Uint8Array(8)], "image.png", { type: "image/png" }));
    textarea.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }));
  });
  await expect.poll(() => calls(page, "write_terminal")).toEqual([{ id: "t1", data: "\x1bv" }]);
});

test("Ctrl+C copies a terminal selection and clears it, else sends ^C; Ctrl+Shift+C never sends", async ({ page }) => {
  await launch(page, { projects: [alpha] });
  await page.locator(".panes:not([inert])").getByText("Click to open Terminal").click();
  const screen = (await page.locator(".xterm-screen").boundingBox())!;
  await page.mouse.move(screen.x + 40, screen.y + 9);
  await page.mouse.down();
  await page.mouse.move(screen.x + 300, screen.y + 9, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+Shift+c");
  await page.keyboard.press("Control+c");
  await expect.poll(() => calls(page, "write_terminal")).toEqual([{ id: "t1", data: "\x03" }]);
});

test("terminal output sits at the bottom of the view; a selection over the blank rows takes only the written row", async ({
  page,
}) => {
  await launch(page, { projects: [alpha] });
  await page.locator(".panes:not([inert])").getByText("Click to open Terminal").click();
  const view = (await page.locator(".xterm-viewport").boundingBox())!;
  const rows = await page.locator(".xterm-rows > div").count();
  const rowHeight = (await page.locator(".xterm-screen").boundingBox())!.height / rows;
  await page.mouse.move(view.x + 40, view.y + 9);
  await page.mouse.down();
  await page.mouse.move(view.x + 300, view.y + rows * rowHeight - 10, { steps: 5 });
  await page.mouse.up();
  // The mock shell writes nothing: the cursor's row, the only one written, is drawn last and is all that's selected
  // (xterm redraws it next frame).
  const rowsDrawn = () =>
    page.locator(".xterm-selection div").evaluateAll((selections) => [
      ...new Set(
        selections
          .map((selection) => selection.getBoundingClientRect())
          .filter(({ width, height }) => width > 0 && height > 0)
          .map(({ top }) => top),
      ),
    ]);
  await expect.poll(async () => (await rowsDrawn()).length).toBe(1);
  const [drawn] = await rowsDrawn();
  expect(drawn! + rowHeight).toBeLessThanOrEqual(view.y + view.height);
  expect(drawn! + rowHeight).toBeGreaterThan(view.y + view.height - rowHeight);
  const terminal = page.locator(".terminal:not(.xterm)");
  await expect(terminal).toHaveJSProperty("scrollHeight", await terminal.evaluate((element) => element.clientHeight));
});

test('show-project adds a tab or switches to one; "+" opens a project through it', async ({ page }) => {
  await launch(page, { projects: [alpha], recent: [beta] });
  const names = page.locator(".panes:not([inert]) .sidebar-project .name");
  const current = page.locator(".project-tab[aria-current=page] .name");
  await page.evaluate((path) => window.emit("show-project", path), gamma);
  await expect(names).toHaveText(["alpha", "gamma"]);
  await expect(current).toHaveText("gamma");
  await page.evaluate((path) => window.emit("show-project", path), alpha);
  await expect(names).toHaveText(["alpha", "gamma"]);
  await expect(current).toHaveText("alpha");
  await page.getByLabel("Open project").click();
  await page.getByTitle("Open beta").click();
  await expect(names).toHaveText(["alpha", "gamma", "beta"]);
  await expect(current).toHaveText("beta");
});

test("git outputs open at the last run and stay when focus leaves", async ({ page }) => {
  await launch(page, {
    projects: [alpha],
    stdout: { [status]: ["## main", ...Array.from({ length: 40 }, (_, index) => ` M file${index}.ts`)] },
  });
  await page.setViewportSize({ width: 1600, height: 720 });
  await expect(page.locator(".project")).toHaveAttribute("data-view", "stacked");
  const output = page.locator(".output");
  await showSidebarTab(page, "Changes");
  await page.getByRole("button", { name: "Git outputs" }).click();
  await expect(output.locator(".run").last()).toBeInViewport();
  expect(await output.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await page.locator(".editing").click();
  await expect(output).toBeVisible();
});

test("a progress bar in git outputs redraws one line in place", async ({ page }) => {
  await launch(page, { projects: [alpha], progress: { [status]: ["Receiving 1%", "Receiving 50%"] } });
  await page.setViewportSize({ width: 1600, height: 720 });
  await expect(page.locator(".project")).toHaveAttribute("data-view", "stacked");
  await showSidebarTab(page, "Changes");
  await page.getByRole("button", { name: "Git outputs" }).click();
  await expect(page.locator(".output pre > span")).toHaveText(["Receiving 50%"]);
});

test("a project's git outputs show its own git runs only", async ({ page }) => {
  await launch(page, { projects: [alpha, beta] });
  await tab(page, "beta").click();
  await expect(page.locator(".project-tab[aria-current=page] .name")).toHaveText("beta");
  const panes = page.locator(".panes:not([inert])");
  await panes.getByRole("button", { name: "Git outputs" }).click();
  const betaRuns = async () => (await gitCalls(page)).filter(({ args }) => args.cwd === beta).length;
  expect(await betaRuns()).toBeLessThan((await gitCalls(page)).length);
  await expect.poll(async () => (await panes.locator(".output b").count()) === (await betaRuns())).toBe(true);
});

test("the sidebar's rows pick what the terminal pane shows, a shell or the git outputs; its header names it, no tabs", async ({
  page,
}) => {
  await launch(page, { projects: [alpha] });
  const panes = page.locator(".panes:not([inert])");
  for (const width of [1904, 800]) {
    await page.setViewportSize({ width, height: 1080 });
    const [sidebar, names] = [panes.locator(".sidebar"), panes.locator(".views .crumbs > span")];
    await sidebar.getByRole("tab", { name: "pwsh" }).click();
    await expect(names).toHaveText(["alpha", "pwsh"]);
    await sidebar.getByRole("tab", { name: "git outputs" }).click();
    await expect(names).toHaveText(["alpha", "git outputs"]);
    await expect(panes.locator(".output")).toBeVisible();
    await expect(panes.locator(".views").getByRole("tab")).toHaveCount(0);
  }
});

test("Context's tabs have no ×; git's label counts the changed files", async ({ page }) => {
  await launch(page, { projects: [alpha], stdout: { [status]: ["## main", "M  src/main.ts", " M src/main.ts"] } });
  const tabs = page.locator(".panes:not([inert]) .sidebar-pages .tab");
  await expect(tabs.first()).toHaveText("Changes1");
  await expect(tabs.getByRole("button", { name: /^Close/ })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Changes", exact: true })).toHaveAttribute(
    "title",
    "1 changed file on main",
  );
});

test("the sidebar and terminal stand left of the editor from an FHD screen's width, over it below; 80 columns", async ({
  page,
}) => {
  await launch(page, { projects: [alpha] });
  const box = async (selector: string) => (await page.locator(`.panes:not([inert]) ${selector}`).boundingBox())!;
  await page.setViewportSize({ width: 1903, height: 1080 });
  await expect.poll(async () => (await box(".editing")).y).toBeGreaterThan((await box(".terminal-pane")).y);
  await page.setViewportSize({ width: 1904, height: 1080 });
  await expect.poll(async () => (await box(".terminal-pane")).y).toBe((await box(".editing")).y);
  const editing = await box(".editing");
  expect(editing.x + editing.width).toBeLessThanOrEqual(1904);
  expect((await box(".sidebar")).width).toBeGreaterThanOrEqual(218); // 28 columns
  await page.locator(".panes:not([inert])").getByText("Click to open Terminal").click();
  await expect.poll(() => calls(page, "open_terminal")).toMatchObject([{ cols: 80 }]);
  // The editor's line height (18 px at FHD's 12 px), not xterm's glyph box × the CSS ratio.
  const row = (await page.locator(".panes:not([inert]) .xterm-rows > div").first().boundingBox())!;
  expect(row.height).toBe(
    await page
      .locator(".panes:not([inert]) .editing")
      .evaluate((pane) => Number.parseFloat(getComputedStyle(pane).lineHeight)),
  );
});

for (const [screen, width, height, screenWidth, screenHeight] of [
  ["FHD full", 1904, 1032, 1920, 1080],
  ["FHD split", 952, 1032, 1920, 1080],
  ["2K full", 2544, 1392, 2560, 1440],
  ["2K split", 1272, 1392, 2560, 1440],
] as const) {
  test.describe(screen, () => {
    // The screen too: the FHD rules are `max-device-width: 1920px`, the screen's width, not the window's.
    test.use({ viewport: { width, height }, screen: { width: screenWidth, height: screenHeight } });
    test(`${screen}: with a long file, a shell and more tabs than fit open, only the editor scrolls`, async ({
      page,
    }) => {
      const long = Array.from({ length: 300 }, (_, index) => `${"x".repeat(index)} line ${index}`).join("\n");
      const more = Array.from({ length: 12 }, (_, index) => `C:/work/project-with-a-long-name-${index}`);
      await launch(
        page,
        { projects: [alpha, ...more], files: { [file]: long }, terminals: { [alpha]: ["t1"] } },
        { [`last-file:${alpha}`]: file },
      );
      await expect(page.locator(".panes:not([inert]) .xterm-rows")).toHaveText(/shell t1/);
      // Besides the editor, the list the projects don't fit in: Spaces (FHD split).
      const scrolling = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(":not(.cm-scroller, .spaces)")]
          .filter((element) => element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth)
          .filter(
            (element) => element === document.documentElement || /auto|scroll/.test(getComputedStyle(element).overflow),
          )
          .map((element) => element.className || element.tagName),
      );
      expect(scrolling).toEqual([]);
    });
  });
}

test("top bar tabs that don't fit: only the current one, a hamburger listing them all; all again once they fit", async ({
  page,
}) => {
  const more = Array.from({ length: 12 }, (_, index) => `C:/work/project-with-a-long-name-${index}`);
  await launch(page, { projects: [alpha, ...more] });
  const bar = page.locator(".topbar nav");
  const hamburger = bar.getByRole("button", { name: "All projects" });
  const shown = bar.locator(".project-tab:visible .name");
  await expect(shown).toHaveText(["alpha"]);
  await hamburger.click();
  const menu = page.getByRole("menu", { name: "All projects" });
  await expect(menu.getByRole("menuitem")).toHaveCount(13);
  await menu.getByRole("menuitem", { name: "project-with-a-long-name-3" }).click();
  await expect(menu).toBeHidden();
  await expect(shown).toHaveText(["project-with-a-long-name-3"]);
  await page.setViewportSize({ width: 8000, height: 900 });
  await expect(shown).toHaveCount(13);
  await expect(hamburger).toBeHidden();
});

test("with the sidebar Git and Branches leave the strip for its bottom half, tabbed: under Spaces side by side, behind a tab stacked", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], stdout: { [status]: ["## main", " M src/main.ts"] } });
  const panes = page.locator(".panes:not([inert])");
  const [sidebar, strip] = [panes.locator(".sidebar"), panes.locator(".views .tabs")];
  const [change, spaces] = [sidebar.locator(".git-row", { hasText: "main.ts" }), sidebar.locator(".spaces")];
  const branches = sidebar.getByText(/^Local ·/);
  await page.setViewportSize({ width: 1904, height: 1080 });
  await expect(change).toBeVisible();
  await expect(spaces).toBeVisible();
  await expect(branches).toBeHidden();
  await expect(sidebar.getByRole("tab", { name: "Spaces" })).toBeHidden();
  const [spacesBox, sidebarBox] = [await spaces.boundingBox(), await sidebar.boundingBox()];
  expect(Math.abs(spacesBox!.height - sidebarBox!.height / 2)).toBeLessThan(5); // half, until dragged
  await expect(strip.getByRole("tab", { name: "Changes" })).toHaveCount(0);
  await sidebar.getByRole("tab", { name: "branches" }).click();
  await expect(branches).toBeVisible();
  await expect(change).toBeHidden();
  await sidebar.getByRole("tab", { name: "Changes" }).click();
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(change).toBeVisible();
  await expect(spaces).toBeHidden();
  await sidebar.getByRole("tab", { name: "Spaces" }).click();
  await expect(change).toBeHidden();
  await sidebar.getByRole("tab", { name: "branches" }).click();
  await expect(branches).toBeVisible();
  await expect(spaces).toBeHidden();
});

test("with the sidebar side by side, Git and Branches are tabs under Spaces: one shows at a time, the choice stays", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], stdout: { [status]: ["## main", " M src/main.ts"] } });
  await page.setViewportSize({ width: 1904, height: 1080 });
  const sidebar = page.locator(".panes:not([inert]) .sidebar");
  const [change, branches] = [sidebar.locator(".git-row", { hasText: "main.ts" }), sidebar.getByText(/^Local ·/)];
  await expect(change).toBeVisible();
  await expect(branches).toBeHidden();
  await sidebar.getByRole("tab", { name: "branches" }).click();
  await expect(branches).toBeVisible();
  await expect(change).toBeHidden();
  await expect(sidebar.locator(".spaces")).toBeVisible();
  await page.reload();
  await expect(branches).toBeVisible();
  await expect(change).toBeHidden();
});

test("the tabs view shows one card at a time, Alt+F12 switches; a full screen has side by side only", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], stdout: { [status]: ["## main", " M src/main.ts"] } });
  await expect(page.getByRole("button", { name: /^Tabs/ })).toHaveCount(0);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.getByRole("button", { name: /^Tabs/ }).click();
  const panes = page.locator(".panes:not([inert])");
  await expect(panes.locator(".terminal-pane")).toBeHidden();
  await page.keyboard.press("Alt+F12");
  await expect(panes.locator(".editing")).toBeHidden();
  await expect(panes.locator(".terminal-pane")).toBeVisible();
  // A file opened from the terminal pane is what the user looks at next.
  await panes.locator(".sidebar").getByRole("tab", { name: "Changes", exact: true }).click();
  await panes.locator(".git-row", { hasText: "main.ts" }).click();
  await expect(panes.locator(".editing")).toBeVisible();
  await page.getByRole("button", { name: "Stacked" }).click();
  await expect(panes.locator(".editing")).toBeVisible();
});

test("Alt+← in a terminal goes to the shell, not to caret history", async ({ page }) => {
  await launch(page, { projects: [alpha] });
  await page.locator(".panes:not([inert])").getByText("Click to open Terminal").click();
  await expect.poll(() => calls(page, "open_terminal")).toHaveLength(1);
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect.poll(() => calls(page, "write_terminal")).toEqual([{ id: "t1", data: "\x1b[1;3D" }]);
});

test("a terminal's link opens once: a program reading the mouse opens its own, Shift+click opens it here", async ({
  page,
}) => {
  await launch(page, { projects: [alpha] });
  await page.locator(".panes:not([inert])").getByText("Click to open Terminal").click();
  await expect.poll(() => calls(page, "open_terminal")).toHaveLength(1);
  const url = "https://example.com/docs";
  await page.evaluate(
    (url) => window.printTerminal("t1", `\x1b[2J\x1b[H\x1b]8;;${url}\x1b\\documentation\x1b]8;;\x1b\\`),
    url,
  );
  const link = page.locator(".xterm-rows > div").first().getByText("documentation");
  // xterm's screen, which takes the mouse, lies over its rows: hence `force`.
  await link.click({ force: true });
  await expect.poll(() => calls(page, "open_url")).toEqual([{ url }]);

  await page.evaluate(() => window.printTerminal("t1", "\x1b[?1000h\x1b[?1006h"));
  await expect(page.locator(".enable-mouse-events")).toHaveCount(1);
  await link.click({ force: true });
  await expect
    .poll(async () => (await calls(page, "write_terminal")).map(({ data }) => data))
    .toContainEqual(expect.stringContaining("\x1b[<0;"));
  expect(await calls(page, "open_url")).toEqual([{ url }]);
  await link.click({ force: true, modifiers: ["Shift"] });
  await expect.poll(() => calls(page, "open_url")).toEqual([{ url }, { url }]);
});

test("F1 lists the focused pane's keys", async ({ page }) => {
  await launch(page, { projects: [alpha] });
  await page.keyboard.press("F1");
  const help = page.getByRole("dialog", { name: "Keys" });
  await expect(help).toContainText("Back in caret history");
  await page.keyboard.press("Escape");
  await page.locator(".panes:not([inert])").getByText("Click to open Terminal").click();
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.press("F1");
  await expect(help).toContainText("Close the project");
  await expect(help).not.toContainText("Back in caret history");
});

test.describe("a Mac", () => {
  test.use({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)" });
  test("⌘ takes Ctrl's keys, shown as the Mac writes them, and the traffic lights stand for the window buttons", async ({
    page,
  }) => {
    await launch(page, { projects: [alpha] });
    await expect(page.getByRole("button", { name: "Minimize" })).toHaveCount(0);
    const inFiles = page.getByRole("tab", { name: "In files", exact: true });
    await page.keyboard.press("Control+Shift+KeyF");
    await expect(inFiles).toHaveAttribute("aria-selected", "false");
    await page.keyboard.press("Meta+Shift+KeyF");
    await expect(inFiles).toHaveAttribute("aria-selected", "true");
    await expect(inFiles).toHaveAttribute("title", "⇧ ⇧ Tab, ⌘⇧F");
    await page.keyboard.press("Escape");
    await page.locator(".panes:not([inert])").getByText("Click to open Terminal").click();
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.press("F1");
    await expect(page.getByRole("dialog", { name: "Keys" })).toContainText("Close the project⌘W");
  });
  test("a right-click menu opens on the release, which would light-dismiss it on the press", async ({ page }) => {
    await launch(page, { projects: [alpha] });
    await page
      .locator(".topbar .project-tab[aria-current]")
      .evaluate((tab) => tab.dispatchEvent(new MouseEvent("contextmenu", { buttons: 2, bubbles: true })));
    const menu = page.getByRole("menu", { name: "alpha actions" });
    await expect(menu).toBeHidden();
    await page.evaluate(() => dispatchEvent(new PointerEvent("pointerup")));
    await expect(menu).toBeVisible();
  });
});

test("change bars: git's changed lines, plus edited ones until git answers again after the save; one track mark per run", async ({
  page,
}) => {
  const diff = `call_git_diff_base ${file}`;
  await launch(
    page,
    {
      projects: [alpha],
      files: { [file]: `one\ntwo\nthree\n${"line\n".repeat(1000)}` },
      stdout: { [diff]: ["@@ -2 +2 @@", "-2", "+two"] },
    },
    { [`last-file:${alpha}`]: file },
  );
  const changed = page.locator(".cm-lineNumbers .cm-changed");
  const marks = page.locator(".cm-scroll-mark");
  await expect(changed).toHaveText(["2"]);
  await expect(marks).toHaveCount(1);
  await page.locator(".cm-line").nth(2).click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expect(changed).toHaveText(["2", "3"]);
  await expect(marks).toHaveClass(["cm-scroll-mark cm-changed-branch", "cm-scroll-mark cm-changed-local"]);
  await expect(marks.first()).toBeVisible();
  await page.locator(".editing .pane-header").click();
  await expect(changed).toHaveText(["2"]);
});

test("lines edited before git's first answer get their bars, and git's own moved along, when it arrives", async ({
  page,
}) => {
  await launch(
    page,
    {
      projects: [alpha],
      files: { [file]: "one\ntwo\nthree\n" },
      stdout: { [`call_git_diff_head ${file}`]: ["@@ -2 +2 @@", "-2", "+two"] },
      slowGit: true,
    },
    { [`last-file:${alpha}`]: file },
  );
  await page.locator(".cm-line").first().click();
  await page.keyboard.type("!");
  await page.keyboard.press("Enter");
  await expect(page.locator(".cm-lineNumbers .cm-changed")).toHaveText(["1", "2", "3"]);
});

test("pressing a changed line's number toggles the diff against the base: deleted and added characters marked in the line", async ({
  page,
}) => {
  const diff = `call_git_diff_base ${file}`;
  await launch(
    page,
    {
      projects: [alpha],
      files: { [file]: "one\ntwo!\nthree\n" },
      stdout: { [diff]: ["@@ -2 +2 @@", "-tw0", "+two!"], "call_git_show_base src/main.ts": ["one", "tw0", "three"] },
    },
    { [`last-file:${alpha}`]: file },
  );
  const changed = page.locator(".cm-lineNumbers .cm-changed");
  const [added, deleted] = [page.locator(".cm-changedText"), page.locator(".cm-deletedText")];
  await expect(changed).toHaveText(["2"]);
  await expect(added).toHaveCount(0);
  await changed.click();
  await expect(added).toHaveText("o!");
  await expect(deleted).toHaveText("0");
  await changed.click();
  await expect(added).toHaveCount(0);
  await expect(deleted).toHaveCount(0);
});

test("local bars (HEAD → worktree) and branch bars (base → HEAD) differ; each one's press shows its own diff", async ({
  page,
}) => {
  await launch(
    page,
    {
      projects: [alpha],
      files: { [file]: "one\ntwo!\nthree\nfour!\n" },
      stdout: {
        [`call_git_diff_head ${file}`]: ["@@ -2 +2 @@", "-tw0", "+two!"],
        [`call_git_diff_base ${file}`]: ["@@ -4 +4 @@", "-four", "+four!", "@@ -2 +2 @@", "-tw0", "+two"],
        "call_git_show_head src/main.ts": ["one", "tw0", "three", "four!"],
        "call_git_show_base src/main.ts": ["one", "two", "three", "four"],
      },
    },
    { [`last-file:${alpha}`]: file },
  );
  const [local, branch] = [
    page.locator(".cm-lineNumbers .cm-changed-local"),
    page.locator(".cm-lineNumbers .cm-changed-branch"),
  ];
  const [added, deleted] = [page.locator(".cm-changedText"), page.locator(".cm-deletedText")];
  await expect(local).toHaveText(["2"]);
  await expect(branch).toHaveText(["4"]);
  await local.click();
  await expect(deleted).toHaveText("0");
  await local.click();
  await expect(deleted).toHaveCount(0);
  await branch.click();
  await expect(added).toHaveText(["!", "!"]);
  await expect(deleted).toHaveCount(0);
});

const splitScenario = {
  projects: [alpha],
  files: { [file]: "one\ntwo!\nthree\n" },
  stdout: {
    [`call_git_diff_head ${file}`]: ["@@ -2 +2 @@", "-tw0", "+two!"],
    "call_git_show_head src/main.ts": ["one", "tw0", "three"],
  },
};

test("a double click on a local bar opens HEAD's file read-only in its own card beside the editor; Esc closes it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await launch(page, splitScenario, { [`last-file:${alpha}`]: file });
  const changed = page.locator(".cm-lineNumbers .cm-changed-local");
  await expect(changed).toHaveText(["2"]);
  await page.locator(".editing .cm-line").nth(2).click();
  await changed.dblclick();
  const [original, editor] = [page.locator(".original .cm-line"), page.locator(".editing .cm-line")];
  await expect(original).toHaveText(["one", "tw0", "three", ""]);
  await expect(editor).toHaveText(["one", "two!", "three", ""]);
  await expect(page.locator(".original .cm-content")).toHaveAttribute("aria-readonly", "true");
  await expect(page.locator(".original .original-revision")).toHaveText("HEAD");
  await expect(page.locator(".original .cm-removed-line")).toHaveText(["tw0"]);
  await expect(page.locator(".editing .cm-added-line")).toHaveText(["two!"]);
  await editor.nth(2).click();
  await page.keyboard.type("!");
  await expect(page.locator(".editing .cm-added-line")).toHaveText(["two!", "three!"]);
  await page.keyboard.press("Escape");
  await expect(page.locator(".original")).toBeHidden();
  await expect(page.locator(".cm-added-line")).toHaveCount(0);
  await page.keyboard.type("?");
  await expect(editor.nth(2)).toHaveText("three!?");
});

const commit = (page: Page) =>
  page.evaluate(
    ([alpha]) => {
      window.scenario.stdout!["call_git_show_head src/main.ts"] = ["one", "two!", "three"];
      window.emit("git-changed", alpha);
    },
    [alpha],
  );

test("a commit while the unified diff is open updates its old side, no toggle needed", async ({ page }) => {
  await launch(page, splitScenario, { [`last-file:${alpha}`]: file });
  const [changed, deleted] = [page.locator(".cm-lineNumbers .cm-changed-local"), page.locator(".cm-deletedText")];
  await changed.click();
  await expect(deleted).toHaveText("0");
  await commit(page);
  await expect(deleted).toHaveCount(0);
  await expect(page.locator(".cm-deletedLine")).toHaveCount(0);
});

test("a commit while the original card is open updates it and its marks, no toggle needed", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await launch(page, splitScenario, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-lineNumbers .cm-changed-local").dblclick();
  const old = page.locator(".original .cm-line");
  await expect(old).toHaveText(["one", "tw0", "three", ""]);
  await commit(page);
  await expect(old).toHaveText(["one", "two!", "three", ""]);
  await expect(page.locator(".original .cm-removed-line")).toHaveCount(0);
  await expect(page.locator(".editing .cm-added-line")).toHaveCount(0);
});

test("git failing while a diff is open leaves its old side as it was", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await launch(page, { ...splitScenario, stderr: {} }, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-lineNumbers .cm-changed-local").dblclick();
  const old = page.locator(".original .cm-line");
  await expect(old).toHaveText(["one", "tw0", "three", ""]);
  const asked = (await calls(page, "call_git_show_head")).length;
  await page.evaluate(
    () => (window.scenario.stderr!["call_git_show_head src/main.ts"] = ["fatal: unable to read tree"]),
  );
  await commit(page);
  await expect.poll(() => calls(page, "call_git_show_head")).toHaveLength(asked + 1);
  await expect(old).toHaveText(["one", "tw0", "three", ""]);
});

test("the original card's × closes it", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await launch(page, splitScenario, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-lineNumbers .cm-changed-local").dblclick();
  await expect(page.locator(".original")).toBeVisible();
  await page.getByRole("button", { name: "Close the original" }).click();
  await expect(page.locator(".original")).toBeHidden();
});

test("a window narrowed past the original card's room closes it for the unified diff", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await launch(page, splitScenario, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-lineNumbers .cm-changed-local").dblclick();
  await expect(page.locator(".original")).toBeVisible();
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(page.locator(".original")).toBeHidden();
  await expect(page.locator(".cm-deletedText")).toHaveText("0");
});

// 80 lines with one inserted after the first and the 30th deleted: long enough to scroll.
const [oldLines, newLines] = [
  Array.from({ length: 80 }, (_, index) => `const l${index + 1} = ${index + 1};`),
  [] as string[],
];
newLines.push(oldLines[0]!, "const inserted = 0;", ...oldLines.slice(1, 29), ...oldLines.slice(30));
const longSplitScenario = {
  projects: [alpha],
  files: { [file]: `${newLines.join("\n")}\n` },
  stdout: {
    [`call_git_diff_head ${file}`]: ["@@ -1,0 +2 @@", "+const inserted = 0;", "@@ -30 +30,0 @@", "-const l30 = 30;"],
    "call_git_show_head src/main.ts": oldLines,
  },
};

test("a wheel on the editor scrolls the original too, the lines at the top level", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 1080 });
  await launch(page, longSplitScenario, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-lineNumbers .cm-changed-local").first().dblclick();
  const box = async (locator: Locator) => (await locator.boundingBox())!;
  const old = page.locator(".original .cm-line", { hasText: "l20 = 20" });
  const current = page.locator(".editing .cm-line", { hasText: "l20 = 20" });
  await expect(old).toBeVisible();
  const start = (await box(current)).y;
  const editor = await box(page.locator(".editing .cm-content"));
  await page.mouse.move(editor.x + 200, editor.y + 100);
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => (await box(current)).y).toBeLessThan(start - 100);
  // Polled: the scroll is animated, and the two boxes are read one after the other.
  await expect.poll(async () => (await box(old)).y - (await box(current)).y).toBeCloseTo(0, 0);
});

test("a narrow window keeps the unified diff on a double click", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await launch(page, splitScenario, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-lineNumbers .cm-changed-local").dblclick();
  await expect(page.locator(".cm-deletedText")).toHaveText("0");
  await expect(page.locator(".original")).toBeHidden();
});

test("a file git doesn't track has no change bars, edited lines neither", async ({ page }) => {
  await launch(
    page,
    {
      projects: [alpha],
      files: { [file]: "one\ntwo\n" },
      stdout: { [`call_git_diff_base ${file}`]: ["@@ -1 +1 @@"] },
      stderr: { [`call_git_ls_files ${file}`]: [`error: pathspec '${file}' did not match any file(s) known to git`] },
    },
    { [`last-file:${alpha}`]: file },
  );
  await expect.poll(() => calls(page, "call_git_ls_files")).toHaveLength(1);
  await page.locator(".cm-line").first().click();
  await page.keyboard.type("!");
  await expect(page.locator(".cm-lineNumbers .cm-changed")).toHaveCount(0);
  expect(await calls(page, "call_git_diff_base")).toHaveLength(0);
});

test("a file new since the base: all its lines changed, its diff all added", async ({ page }) => {
  await launch(
    page,
    {
      projects: [alpha],
      files: { [file]: "one\ntwo\n" },
      stdout: { [`call_git_diff_base ${file}`]: ["@@ -0,0 +1,2 @@", "+one", "+two"] },
      stderr: { "call_git_show_base src/main.ts": ["fatal: path 'src/main.ts' exists on disk, but not in 'HEAD'"] },
    },
    { [`last-file:${alpha}`]: file },
  );
  const changed = page.locator(".cm-lineNumbers .cm-changed");
  await expect(changed).toHaveText(["1", "2"]);
  await changed.first().click();
  await expect(page.locator(".cm-insertedLine")).toHaveCount(2);
  await expect(page.locator(".cm-deletedChunk")).toHaveText(""); // the merge view's empty chunk: nothing deleted
});

test("pressing a change's track mark scrolls to it", async ({ page }) => {
  const diff = `call_git_diff_base ${file}`;
  await launch(
    page,
    { projects: [alpha], files: { [file]: "line\n".repeat(1000) }, stdout: { [diff]: ["@@ -700 +700 @@"] } },
    { [`last-file:${alpha}`]: file },
  );
  const changed = page.locator(".cm-lineNumbers .cm-changed");
  await expect(changed).toHaveCount(0);
  await page.locator(".cm-scroll-mark").click();
  await expect(changed).toHaveText(["700"]);
  await expect(changed).toBeInViewport();
});

test("outside a repository, Context offers git init behind a Yes / No box", async ({ page }) => {
  await launch(page, {
    projects: [alpha],
    stderr: { [status]: ["fatal: not a git repository (or any of the parent directories): .git"] },
  });
  const runs = async () => (await gitCalls(page)).map(({ cmd }) => cmd);
  const question = page.getByRole("dialog");
  await page.getByRole("button", { name: "Initialize one…" }).click();
  await expect(question).toContainText("Initialize a Git repository");
  await page.keyboard.press("Escape");
  await expect(question).toHaveCount(0);
  expect(await runs()).not.toContain("call_git_init");
  // Outside a repository git diff fails with its --no-index usage: it must not run, or its error could show instead.
  expect((await runs()).filter((cmd) => cmd.startsWith("call_git_diff"))).toEqual([]);
  await page.getByRole("button", { name: "Initialize one…" }).click();
  await question.getByRole("button", { name: "Yes" }).click();
  await expect.poll(runs).toContain("call_git_init");
  await expect(question).toHaveCount(0);
});

test("hovering a change shows + to stage it, a staged one − to unstage; a list's label does all of them", async ({
  page,
}) => {
  await launch(page, {
    projects: [alpha],
    stdout: { [status]: ["## main", "M  src/staged.ts", " M src/main.ts", "?? notes 1.txt"] },
  });
  await expect(page.getByRole("button", { name: "Stage notes 1.txt" })).toBeHidden();
  const press = async (row: Locator) => {
    await row.hover();
    await row.getByRole("button", { name: /^(Stage|Unstage)/ }).click();
  };
  await press(page.locator(".git-row", { hasText: "notes 1.txt" }));
  await press(page.locator(".git-row", { hasText: "staged.ts" }));
  await press(page.locator(".git-list-header", { hasText: "Changes" }));
  await press(page.locator(".git-list-header", { hasText: "Staged" }));
  await expect
    .poll(() => stagings(page))
    .toEqual([
      ["call_git_add", "notes 1.txt"],
      ["call_git_reset", "src/staged.ts"],
      ["call_git_add", null],
      ["call_git_reset", null],
    ]);
});

const feature = "C:/work/alpha-feature";
const worktreeList = [
  `worktree ${alpha}`,
  "HEAD a1b2c3d4e5",
  "branch refs/heads/main",
  "",
  "worktree C:/work/alpha-fix",
  "HEAD f6e5d4c3b2",
  "detached",
  "",
  `worktree ${feature}`,
  "HEAD 0123456789",
  "branch refs/heads/feature",
];

test("only opened worktrees show under their project: its + lists git's others, × forgets one, a gone one is dropped", async ({
  page,
}) => {
  const openedKey = `opened-worktrees:${alpha}`;
  await launch(
    page,
    { projects: [alpha], stdout: { call_git_worktree_list: worktreeList } },
    { [openedKey]: JSON.stringify(["C:/work/alpha-gone"]) },
  );
  const sidebar = page.locator(".panes:not([inert]) .sidebar");
  const rows = sidebar.locator(".sidebar-worktree");
  const opened = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), openedKey);
  await expect.poll(opened).toEqual([]);
  await expect(rows).toHaveCount(0);
  await sidebar.locator(".sidebar-project-row").hover();
  await sidebar.getByRole("button", { name: "Open a worktree of alpha" }).click();
  await expect(sidebar.getByRole("menuitem")).toHaveText(["f6e5d4c", "feature", "New worktree…"]);
  await sidebar.getByRole("menuitem", { name: "feature" }).click();
  await expect(rows).toHaveText(["feature"]);
  expect(await opened()).toEqual(["C:/work/alpha-feature"]);
  await sidebar.locator(".sidebar-worktree-row").hover();
  await sidebar.getByRole("button", { name: "Close feature" }).click();
  await expect(rows).toHaveCount(0);
});

test("New worktree… adds a branch's checkout in <project>-worktrees, asking again with git's error; the bin removes one (asked), forced once git refuses, the editor back in the project", async ({
  page,
}) => {
  const openedKey = `opened-worktrees:${alpha}`;
  await launch(
    page,
    {
      projects: [alpha],
      stdout: { call_git_worktree_list: worktreeList },
      stderr: {
        "call_git_worktree_add C:/work/alpha-worktrees/main main": ["fatal: a branch named 'main' already exists"],
        [`call_git_worktree_remove ${feature}`]: [
          "fatal: 'C:/work/alpha-feature' contains modified or untracked files",
        ],
      },
    },
    { [openedKey]: JSON.stringify([feature]), [`checkout:${alpha}`]: feature },
  );
  const sidebar = page.locator(".panes:not([inert]) .sidebar");
  const dialog = page.getByRole("dialog");
  const opened = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), openedKey);
  await sidebar.locator(".sidebar-project-row").hover();
  await sidebar.getByRole("button", { name: "Open a worktree of alpha" }).click();
  await sidebar.getByRole("menuitem", { name: "New worktree…" }).click();
  await dialog.getByRole("textbox", { name: "Branch" }).fill("main");
  await dialog.getByRole("textbox", { name: "Branch" }).press("Enter");
  await expect(dialog).toContainText("a branch named 'main' already exists");
  await dialog.getByRole("textbox", { name: "Branch" }).fill("fix/login");
  await dialog.getByRole("button", { name: "Yes" }).click();
  await expect.poll(opened).toEqual([feature, "C:/work/alpha-worktrees/fix-login"]);
  expect(await calls(page, "call_git_worktree_add")).toMatchObject([
    { path: "C:/work/alpha-worktrees/main", branch: "main" },
    { path: "C:/work/alpha-worktrees/fix-login", branch: "fix/login" },
  ]);

  await expect(sidebar.locator(".sidebar-worktree")).toHaveAttribute("aria-current", "page");
  await sidebar.locator(".sidebar-worktree-row").hover();
  await sidebar.getByRole("button", { name: "Remove feature" }).click();
  await dialog.getByRole("button", { name: "Yes" }).click();
  await expect(dialog).toContainText("contains modified or untracked files");
  await dialog.getByRole("button", { name: "Yes" }).click();
  await expect(sidebar.locator(".sidebar-worktree")).toHaveCount(0);
  expect(await calls(page, "call_git_worktree_remove")).toMatchObject([
    { path: feature, force: false },
    { path: feature, force: true },
  ]);
  await expect(sidebar.locator(".sidebar-project")).toHaveAttribute("aria-current", "page");
});

test("a worktree's click makes it the editor's checkout, Git there; the project's row takes the editor back; a remembered one git dropped falls back", async ({
  page,
}) => {
  await launch(
    page,
    { projects: [alpha], stdout: { call_git_worktree_list: worktreeList } },
    { [`opened-worktrees:${alpha}`]: JSON.stringify([feature]), [`checkout:${alpha}`]: "C:/work/alpha-gone" },
  );
  const sidebar = page.locator(".panes:not([inert]) .sidebar");
  const [project, worktree] = [sidebar.locator(".sidebar-project"), sidebar.locator(".sidebar-worktree")];
  await expect(project).toHaveAttribute("aria-current", "page");
  await worktree.click();
  await expect(worktree).toHaveAttribute("aria-current", "page");
  await expect(project).not.toHaveAttribute("aria-current");
  await expect
    .poll(() => calls(page, "open_checkout"))
    .toEqual([
      { cwd: alpha, checkout: "C:/work/alpha-gone" },
      { cwd: alpha, checkout: feature },
    ]);
  await expect.poll(() => calls(page, "call_git_status")).toContainEqual(expect.objectContaining({ cwd: feature }));
  await project.click();
  await expect(project).toHaveAttribute("aria-current", "page");
  expect(await page.evaluate((key) => localStorage.getItem(key), `checkout:${alpha}`)).toBe(alpha);
});

const windowFile = { folder: alpha, inRepository: true, path: file, place: { line: 2, column: 3 } };

test("`ide desktop open-file`: the window is the file's editor and status line alone, at the place asked for; asked again, the caret moves; an edit saves", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await launch(page, { projects: [], files: { [file]: "one\ntwo\n" }, windowFile });
  await expect(page.locator(".cm-content")).toHaveText("onetwo");
  await expect(page.locator(".topbar, .context, .terminal-pane")).toHaveCount(0);
  await expect(page.locator(".file-window .status-line")).toContainText("2:3");
  expect(await page.locator(".file-window").boundingBox()).toEqual({ x: 0, y: 0, width: 900, height: 700 });

  await page.evaluate(() => window.openWindowFileAgain({ line: 1, column: 2 }));
  await expect(page.locator(".file-window .status-line")).toContainText("1:2");
  await page.locator(".cm-content").press("x");
  await page.keyboard.press("Control+s");
  await expect.poll(() => calls(page, "write_file")).toMatchObject([{ root: alpha, path: file, text: "oxne\ntwo\n" }]);
});

test("a file window says why its file can't be read", async ({ page }) => {
  await launch(page, { projects: [], windowFile });
  await expect(page.locator(".file-window .problem")).toBeVisible();
  await expect(page.locator(".cm-content")).toHaveCount(0);
});

test("every checkout's shells show under it at once, any one a click away; a worktree with shells stays, without ×, marked gone once git drops it", async ({
  page,
}) => {
  await launch(page, {
    projects: [alpha],
    stdout: { call_git_worktree_list: worktreeList },
    terminals: { [alpha]: ["t7", { id: "t8", checkout: feature }, { id: "t9", checkout: "C:/work/alpha-removed" }] },
  });
  const sidebar = page.locator(".panes:not([inert]) .sidebar");
  const shellsOf = (name: string) => sidebar.getByRole("tablist", { name: `Shells of ${name}`, exact: true });
  await expect(shellsOf("alpha").getByRole("tab")).toHaveCount(1);
  await expect(sidebar.locator(".sidebar-worktree")).toHaveText(["feature", "alpha-removed"]);
  await expect(sidebar.locator(".sidebar-worktree").getByLabel("Gone")).toHaveCount(1);
  await expect(shellsOf("alpha-removed").getByRole("tab")).toHaveCount(1);
  await shellsOf("feature").getByRole("tab").click();
  await expect(page.locator(".panes:not([inert]) .layer:not([hidden]) .xterm-rows")).toContainText("shell t8");
  await expect(page.locator(".views .crumbs")).toContainText("alpha-feature");
  await sidebar.locator(".sidebar-worktree-row", { hasText: "feature" }).hover();
  await sidebar.getByRole("button", { name: "New shell in feature" }).click();
  await expect.poll(() => calls(page, "open_terminal")).toMatchObject([{ cwd: alpha, checkout: feature }]);
  await expect(shellsOf("feature").getByRole("tab")).toHaveCount(2);
});

test("stashes under the changes: apply / drop (asked) run on the hash's index in a fresh list; one opens to its files, untracked too, a file in the editor and its ± its diff; Stash takes a message and untracked", async ({
  page,
}) => {
  const [parent, untracked] = ["c".repeat(40), "d".repeat(40)];
  await launch(page, {
    projects: [alpha],
    files: { [`${alpha}/login.ts`]: "on the disk\n" },
    stdout: {
      [status]: ["## main", " M src/main.ts", "?? notes.txt"],
      call_git_stash_list: ["a1\t2 hours ago\tOn main: newer", "b2\t3 days ago\tOn main: older"],
      "call_git_parents b2": [parent, "e".repeat(40), untracked],
      [`call_git_compare ${parent} b2`]: [":100644 100644 1a2b3c4 5d6e7f8 M\tlogin.ts", "1\t1\tlogin.ts"],
      [`call_git_compare 4b825dc642cb6eb9a060e54bf8d69288fbee4904 ${untracked}`]: [
        ":000000 100644 0000000 1a2b3c4 A\tdraft.ts",
        "1\t0\tdraft.ts",
      ],
      [`call_git_show_commit ${parent} login.ts`]: ["before"],
      "call_git_show_commit b2 login.ts": ["stashed"],
    },
  });
  const stashCalls = async () =>
    (await gitCalls(page))
      .filter(({ cmd }) => cmd.startsWith("call_git_stash_") && cmd !== "call_git_stash_list")
      .map(({ cmd, args }) => [cmd, args.index ?? { message: args.message, untracked: args.untracked }]);
  const question = page.getByRole("dialog");
  const older = page.locator(".git-row", { hasText: "older" });
  await older.hover();
  await older.getByRole("button", { name: /^Apply/ }).click();
  await older.getByRole("button", { name: /^Drop/ }).click();
  await expect(question).toContainText("On main: older");
  await question.getByRole("button", { name: "Yes" }).click();
  await older.locator(".row-name").click();
  await expect(page.locator(".row-files .section-row")).toContainText(["login.ts", "draft.ts"]);
  await page.locator(".row-files .section-row", { hasText: "login.ts" }).click();
  await expect(page.locator(".editing .cm-content")).toHaveText("on the disk");
  await page.getByRole("button", { name: "Show the diff of login.ts" }).click();
  await expect(page.getByRole("region", { name: "Diff" })).toContainText("stashed");
  await page.getByRole("button", { name: "Stash…", exact: true }).click();
  await question.getByRole("checkbox").check();
  await question.getByRole("textbox", { name: "Stash message" }).fill("--all");
  await question.getByRole("textbox", { name: "Stash message" }).press("Enter");
  await expect.poll(stashCalls).toEqual([
    ["call_git_stash_apply", 1],
    ["call_git_stash_drop", 1],
    ["call_git_stash_push", { message: "--all", untracked: true }],
  ]);
});

test("branches: local with ahead / behind, remote ones listed only once opened; a click only selects, its Switch button switches (a remote one tracked), git's refusal shows", async ({
  page,
}) => {
  await launch(page, {
    projects: [alpha],
    stdout: {
      call_git_branch_list: ["*\trefs/heads/main\tahead 1, behind 2\t1700000000", " \trefs/heads/fix\t\t1600000000"],
      "call_git_branch_list remote": [
        " \trefs/remotes/origin/HEAD\t\t1600000000",
        " \trefs/remotes/origin/main\t\t1600000000",
      ],
    },
    stderr: { "call_git_switch fix": ["error: Your local changes would be overwritten"] },
  });
  const remoteListed = async () =>
    (await gitCalls(page)).some(({ cmd, args }) => cmd === "call_git_branch_list" && args.remote);
  const rows = page.locator(".section-row[title]");
  await showSidebarTab(page, "Branches");
  await expect(rows).toContainText(["main↑1 ↓2", "fix"]);
  expect(await remoteListed()).toBe(false);
  await page.getByRole("button", { name: /Remote$/ }).click();
  await expect(rows).toContainText(["main↑1 ↓2", "fix", "origin/main"]);
  const switches = async () => (await calls(page, "call_git_switch")).map((args) => [args.branch, args.track]);
  await rows.nth(0).hover();
  await expect(page.getByRole("button", { name: "Switch to main", exact: true })).toHaveCount(0);
  await rows.nth(1).click();
  await rows.nth(0).hover();
  await expect(page.getByRole("button", { name: "Switch to fix" })).toBeVisible();
  expect(await switches()).toEqual([]);
  await page.getByRole("button", { name: "Switch to fix" }).click();
  await expect(page.getByRole("alert")).toHaveText("error: Your local changes would be overwritten");
  await rows.nth(2).hover();
  await page.getByRole("button", { name: "Switch to origin/main" }).click();
  await expect.poll(switches).toEqual([
    ["fix", false],
    ["origin/main", true],
  ]);
});

test("branches: the filter searches the remote ones too; New asks again with git's refusal; Delete asks, and again for one not merged", async ({
  page,
}) => {
  await launch(page, {
    projects: [alpha],
    stdout: {
      call_git_branch_list: ["*\trefs/heads/main\t\t1700000000", " \trefs/heads/fix\t\t1600000000"],
      "call_git_branch_list remote": [" \trefs/remotes/origin/fix\t\t1600000000"],
    },
    stderr: {
      "call_git_branch_create fix": ["fatal: a branch named 'fix' already exists"],
      "call_git_branch_delete fix": ["error: the branch 'fix' is not fully merged"],
    },
  });
  const question = page.getByRole("dialog");
  await showSidebarTab(page, "Branches");
  await page.getByRole("searchbox", { name: "Filter branches" }).fill("FI");
  await expect(page.locator(".section-row[title]")).toContainText(["fix", "origin/fix"]);
  await page.getByRole("button", { name: "New…" }).click();
  await question.getByRole("textbox", { name: "Branch" }).fill("fix");
  await question.getByRole("textbox", { name: "Branch" }).press("Enter");
  await expect(question).toContainText("already exists");
  await question.getByRole("textbox", { name: "Branch" }).fill("fix-2");
  await question.getByRole("button", { name: "Yes" }).click();
  await page.locator(".section-row[title=fix]").hover();
  await page.getByRole("button", { name: "Delete fix", exact: true }).click();
  await question.getByRole("button", { name: "Yes" }).click();
  await expect(question).toContainText("isn't merged");
  await question.getByRole("button", { name: "Yes" }).click();
  await expect
    .poll(async () => (await calls(page, "call_git_branch_create")).map((args) => args.branch))
    .toEqual(["fix", "fix-2"]);
  await expect
    .poll(async () => (await calls(page, "call_git_branch_delete")).map((args) => args.force))
    .toEqual([false, true]);
});

const base = "a".repeat(40);
const head = "b".repeat(40);

test("a changed file opens in the editor, its ± shows its diff there until Esc or a click on the file; a deleted one opens its diff over the editor; the pane's text isn't selectable", async ({
  page,
}) => {
  const lines = Array.from({ length: 200 }, (_, index) => `line ${index}`);
  await launch(page, {
    projects: [alpha],
    files: { [`${alpha}/src/main.ts`]: `${[...lines, "now"].join("\n")}\n` },
    stdout: {
      [status]: ["## main", " M src/main.ts", " D gone.ts"],
      call_git_diff_numstat: ["1\t1\tsrc/main.ts", "0\t1\tgone.ts"],
      "call_git_show_head src/main.ts": [...lines, "before"],
      "call_git_show_head gone.ts": ["the last text"],
    },
  });
  const row = page.locator(".section-row", { hasText: "main.ts" });
  const covering = page.getByRole("region", { name: "Diff" });
  const deleted = page.locator(".editing .cm-deletedChunk");
  const showDiff = page.getByRole("button", { name: "Show the diff of src/main.ts" });
  await expect(page.locator(".context-section").first()).toHaveCSS("user-select", "none");
  await row.click();
  await expect(page.locator(".editing .cm-content")).toContainText("line 1");
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(deleted).toHaveCount(0);

  await showDiff.click();
  await expect(deleted).toContainText("before");
  await expect(deleted).toBeInViewport();
  await expect(covering).toHaveCount(0);
  await expect(page.locator(".editing .cm-content")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(deleted).toHaveCount(0);
  await showDiff.click();
  await expect(deleted).toContainText("before");
  await row.click();
  await expect(deleted).toHaveCount(0);

  await page.locator(".section-row", { hasText: "gone.ts" }).click();
  await expect(covering).toContainText("the last text");
  await expect(covering).toContainText("HEAD → now");
  // Esc closes it, so do the keys going to what's under it.
  await expect(covering.locator(".cm-content")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(covering).toHaveCount(0);
  await page.getByRole("button", { name: "Show the diff of gone.ts" }).click();
  await expect(covering.locator(".cm-content")).toBeFocused();
  await searchBar(page).focus();
  await expect(covering).toHaveCount(0);
});

test("Compare with a branch adds the files committed since it under the staged and unstaged ones; ± diffs one from there in the editor, also in place of its uncommitted diff", async ({
  page,
}) => {
  await launch(page, {
    projects: [alpha],
    files: { [`${alpha}/src/main.ts`]: "one\nnow\n" },
    stdout: {
      [status]: ["## fix", " M src/main.ts", "?? new.ts"],
      "call_git_compare_base develop": [base],
      [`call_git_compare ${base}`]: [":100644 100644 1a2b3c4 0000000 M\tsrc/main.ts", "1\t1\tsrc/main.ts"],
      [`call_git_show_commit ${base} src/main.ts`]: ["one", "before"],
      "call_git_show_head src/main.ts": ["one", "committed"],
    },
  });
  await page.getByRole("button", { name: "Last commit ▾" }).click();
  await page.getByRole("menuitem", { name: "Another branch…" }).click();
  await page.getByRole("dialog").getByRole("combobox", { name: "Branch" }).fill("develop");
  await page.getByRole("dialog").getByRole("button", { name: "Yes" }).click();
  await expect(page.getByRole("button", { name: "develop ▾" })).toBeVisible();
  await expect(page.locator(".git-list-header")).toContainText(["Staged · 0", "Changes · 2", "Committed · 1"]);
  await expect(page.getByRole("textbox", { name: "Commit message" })).toBeVisible();
  const rows = page.locator(".git-row", { hasText: "main.ts" });
  const deleted = page.locator(".editing .cm-deletedChunk");
  await rows.nth(0).hover();
  await rows.nth(0).getByRole("button", { name: "Show the diff" }).click();
  await expect(deleted).toContainText("committed");
  await rows.nth(1).hover();
  await rows.nth(1).getByRole("button", { name: "Show the diff" }).click();
  await expect(deleted).toContainText("before");
  await expect(deleted).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Diff" })).toHaveCount(0);
});

for (const { why, stdout, stderr } of [
  { why: "there's no pull request", stdout: {}, stderr: { call_gh_pull_request_base: ["no pull requests found"] } },
  {
    why: "its base isn't fetched",
    stdout: { call_gh_pull_request_base: ["develop"] },
    stderr: { "call_git_compare_base origin/develop": ["fatal: Not a valid object name origin/develop"] },
  },
]) {
  test(`Compare with the pull request's base falls back to the branch's start when ${why}`, async ({ page }) => {
    await launch(page, {
      projects: [alpha],
      stdout: {
        [status]: ["## fix"],
        call_git_compare_base: [base],
        [`call_git_compare ${base}`]: [":000000 100644 0000000 1a2b3c4 A\tlogin.ts", "1\t0\tlogin.ts"],
        ...stdout,
      },
      stderr,
    });
    await page.getByRole("button", { name: "Last commit ▾" }).click();
    await page.getByRole("menuitem", { name: "Pull request base" }).click();
    await expect(page.locator(".git-list-header")).toContainText(["Committed · 1 (no pull request base: since the"]);
    await expect(page.locator(".section-row", { hasText: "login.ts" })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
}

test("comments on a file's diff in the editor and on a deleted file's gather in one list and go to the shown agent together; without one they stay", async ({
  page,
}) => {
  await launch(page, {
    projects: [alpha],
    files: { [`${alpha}/src/main.ts`]: "one\nnow\n" },
    terminals: { [alpha]: [{ id: "t7", checkout: alpha, key: "k7" }] },
    stdout: {
      [status]: ["## main", " M src/main.ts", " D gone.ts"],
      call_git_diff_numstat: ["1\t1\tsrc/main.ts", "0\t1\tgone.ts"],
      "call_git_show_head src/main.ts": ["one", "before"],
      "call_git_show_head gone.ts": ["the last text"],
    },
  });
  const question = page.getByRole("dialog");
  const diff = page.getByRole("region", { name: "Diff" });
  await page.locator(".section-row", { hasText: "gone.ts" }).click();
  await diff.getByRole("button", { name: "Comment…" }).click();
  await question.getByRole("textbox", { name: "Comment on gone.ts:1" }).fill("rename it");
  await page.keyboard.press("Enter");
  await expect(diff.getByRole("listitem")).toHaveCount(1);
  await page.locator(".section-row", { hasText: "main.ts" }).hover();
  await page.getByRole("button", { name: "Show the diff of src/main.ts" }).click();
  await expect(diff).toHaveCount(0);
  const review = page.getByRole("region", { name: "Review comments" });
  await page.locator(".editing .cm-changedLine").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Comment…" }).click();
  await question.getByRole("textbox", { name: "Comment on src/main.ts:2" }).fill("why now?");
  await page.keyboard.press("Enter");
  await expect(review.getByRole("listitem")).toHaveCount(2);
  await expect(review).toBeInViewport({ ratio: 1 });
  await review.getByRole("button", { name: "Remove rename it" }).click();
  const send = review.getByRole("button", { name: "Send 1 to the agent" });
  await send.click();
  await expect(review.getByRole("alert")).toContainText("Show a shell with an agent");
  await page.evaluate(() => window.reportStatus("t7", "claude-code"));
  await send.click();
  await expect(review).toHaveCount(0);
  await expect
    .poll(async () => (await calls(page, "write_terminal")).map(({ data }) => data).join(""))
    .toContain(`${alpha}/src/main.ts:2\r\`\`\`\rnow\r\`\`\`\rwhy now?`);
});

test("pull requests: a group is asked for once opened, all by the filter; one lists its files without a checkout; Check out asks, then runs gh; the branch without one offers to create it", async ({
  page,
}) => {
  const pull = {
    number: 12,
    title: "Fix the login",
    url: "https://github.com/a/b/pull/12",
    draft: false,
    author: "dana",
    base: "develop",
    baseHash: base,
    head: "fix",
    headHash: head,
    updated: "2024-01-01T00:00:00Z",
    review: "REVIEW_REQUIRED",
    checks: "passed",
  };
  await launch(page, {
    projects: [alpha],
    stdout: {
      [status]: ["## main"],
      "call_gh_pull_request_list review": [JSON.stringify(pull)],
      [`call_git_compare_base ${base} ${head}`]: [base],
      [`call_git_compare ${base} ${head}`]: [":000000 100644 0000000 1a2b3c4 A\tlogin.ts", "1\t0\tlogin.ts"],
      [`call_git_show_commit ${head} login.ts`]: ["login()"],
    },
    stderr: { "call_gh_pull_request_list all": ["To get started with GitHub CLI, please run:  gh auth login"] },
  });
  const question = page.getByRole("dialog");
  const lists = async () => (await calls(page, "call_gh_pull_request_list")).length;
  await expect(page.locator(".git-list-header, .section-note").first()).toBeAttached();
  expect(await lists()).toBe(0);
  await showSidebarTab(page, "Pull requests");
  await expect(page.locator(".pull-request-detail")).toContainText("checks passed · needs review");
  expect(await lists()).toBe(1);
  await page.locator(".pull-request").click();
  await page.locator(".row-files .section-row", { hasText: "login.ts" }).click();
  await expect(page.getByRole("region", { name: "Diff" })).toContainText("login()");
  await showSidebarTab(page, "Pull requests");
  await page.getByRole("button", { name: "Check out…" }).click();
  await question.getByRole("button", { name: "No" }).click();
  expect(await calls(page, "call_gh_pull_request_checkout")).toEqual([]);
  await page.getByRole("button", { name: "Check out…" }).click();
  await question.getByRole("button", { name: "Yes" }).click();
  await expect(page.getByText("#12 is checked out.")).toBeVisible();
  await page.getByRole("button", { name: "Create one…" }).click();
  await expect.poll(() => calls(page, "call_gh_pull_request_create")).toHaveLength(1);
  await page.getByRole("searchbox", { name: "Filter pull requests" }).fill("login");
  await expect(page.getByRole("alert")).toContainText("run gh auth login");
});

test("a pull request's files that failed to load are asked for again by Refresh", async ({ page }) => {
  const pull = { number: 12, title: "Fix", url: "", draft: false, author: "dana", base: "main", baseHash: base };
  const compare = `call_git_compare_base ${base} ${head}`;
  await launch(page, {
    projects: [alpha],
    stdout: {
      "call_gh_pull_request_list review": [
        JSON.stringify({
          ...pull,
          head: "fix",
          headHash: head,
          updated: "2024-01-01T00:00:00Z",
          review: "",
          checks: "",
        }),
      ],
      [compare]: [base],
      [`call_git_compare ${base} ${head}`]: [":000000 100644 0000000 1a2b3c4 A\tlogin.ts", "1\t0\tlogin.ts"],
    },
    stderr: { [compare]: ["fatal: no network"] },
  });
  await showSidebarTab(page, "Pull requests");
  await page.locator(".pull-request").click();
  await expect(page.getByRole("alert")).toHaveText("fatal: no network");
  await page.evaluate((key) => delete window.scenario.stderr![key], compare);
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.locator(".row-files .section-row")).toContainText("login.ts");
});

test("a merge stopped by conflicts says so and holds the commit until they're marked resolved; Abort asks", async ({
  page,
}) => {
  await launch(page, {
    projects: [alpha],
    gitOperation: "merge",
    stdout: { [status]: ["## main", "UU src/both.ts", "M  src/staged.ts"] },
  });
  await expect(page.locator(".git-list-header")).toContainText(["Conflicts · 1", "Staged · 1", "Changes · 0"]);
  await expect(page.getByText("Resolve the conflicts to commit.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Commit", exact: true })).toBeDisabled();
  await page.locator(".git-row", { hasText: "both.ts" }).hover();
  await page.getByRole("button", { name: "Mark resolved src/both.ts" }).click();
  await expect.poll(() => stagings(page)).toEqual([["call_git_add", "src/both.ts"]]);
  await page.getByRole("button", { name: "Abort…" }).click();
  expect(await calls(page, "call_git_abort")).toEqual([]);
  await page.getByRole("dialog").getByRole("button", { name: "Yes" }).click();
  await expect.poll(() => calls(page, "call_git_abort")).toMatchObject([{ operation: "merge" }]);
});

test("↶ discards a file's changes and deletes an untracked one, each after asking", async ({ page }) => {
  await launch(page, {
    projects: [alpha],
    stdout: { [status]: ["## main", " M src/main.ts", "?? notes.txt"] },
  });
  const discard = async (path: string, answer: string) => {
    await page.locator(`.git-row:has([title="${path}"])`).hover();
    await page.getByRole("button", { name: `Discard ${path}` }).click();
    await page.getByRole("dialog").getByRole("button", { name: answer }).click();
  };
  await discard("src/main.ts", "No");
  await discard("src/main.ts", "Yes");
  await discard("notes.txt", "Yes");
  await expect
    .poll(async () => (await calls(page, "call_git_restore")).map((args) => args.path))
    .toEqual(["src/main.ts"]);
  await expect.poll(async () => (await calls(page, "delete_file")).map((args) => args.path)).toEqual(["notes.txt"]);
});

test("with nothing staged Commit takes every change; the message survives a reload; Amend is in ▾, whose second click closes it", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], stdout: { [status]: ["## main", " M src/main.ts"] } });
  const box = page.getByRole("textbox", { name: "Commit message" });
  const commits = async () => (await calls(page, "call_git_commit")).map((args) => [args.message, args.amend]);
  await expect(page.getByText("Write a message to commit.")).toBeVisible();
  await box.fill("half done");
  await page.reload();
  await expect(box).toHaveValue("half done");
  await page.getByRole("button", { name: "Commit all" }).click();
  await expect(box).toHaveValue("");
  expect(await stagings(page)).toEqual([["call_git_add", null]]);
  expect(await commits()).toEqual([["half done", false]]);
  const more = page.getByRole("button", { name: "More commit actions" });
  await more.click();
  await expect(page.getByRole("menuitem")).toHaveText(["Amend the last commit with all"]);
  await more.click();
  await expect(page.getByRole("menuitem")).toHaveCount(0);
  await more.click();
  await page.getByRole("menuitem").click();
  await expect.poll(commits).toEqual([
    ["half done", false],
    [null, true],
  ]);
});

test("a clean project says No changes", async ({ page }) => {
  await launch(page, { projects: [alpha], stdout: { [status]: ["## main"] } });
  await expect(page.getByText("No changes.")).toBeVisible();
});

test("a list over 500 shows the rest when asked and filters by path", async ({ page }) => {
  const many = Array.from({ length: 620 }, (_, index) => `?? out/file-${index}.txt`);
  await launch(page, { projects: [alpha], stdout: { [status]: ["## main", ...many] } });
  const rows = page.locator(".git-row");
  await expect(rows).toHaveCount(500);
  await page.getByRole("button", { name: "Show 120 more" }).click();
  await expect(rows).toHaveCount(620);
  await page.getByRole("searchbox", { name: "Filter changes files" }).fill("FILE-61");
  await expect(rows).toHaveCount(11);
});

test("arrow keys move in the lists, from the filter down; Right and Left open and close a group", async ({ page }) => {
  await launch(page, {
    projects: [alpha],
    stdout: { call_git_branch_list: ["*\trefs/heads/main\t\t1700000000", " \trefs/heads/fix\t\t1600000000"] },
  });
  await showSidebarTab(page, "Branches");
  const remote = page.getByRole("button", { name: /Remote/ });
  const main = page.locator(".section-row[title^=main]");
  await expect(main).toBeVisible();
  await page.getByRole("searchbox", { name: "Filter branches" }).press("ArrowDown");
  await expect(main).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".section-row[title=fix]")).toBeFocused();
  await page.keyboard.press("End");
  await expect(remote).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(remote).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(remote).toHaveAttribute("aria-expanded", "false");
});

test("a branch behind its upstream has Pull beside Commit", async ({ page }) => {
  await launch(page, {
    projects: [alpha],
    stdout: { [status]: ["## main...origin/main [ahead 1, behind 2]"] },
  });
  await page.getByRole("button", { name: "Pull ↓2 ↑1" }).click();
  await expect.poll(() => calls(page, "call_git_pull")).toHaveLength(1);
});

test("Push sits beside Commit with the commits it sends; Force push in its ▾ only when asked; git's error shows over the box", async ({
  page,
}) => {
  await launch(page, {
    projects: [alpha],
    stdout: { [status]: ["## main...origin/main [ahead 1]"] },
    stderr: { call_git_push: ["rejected"] },
  });
  const question = page.getByRole("dialog");
  const pushes = async () => (await calls(page, "call_git_push")).map((args) => args.force);
  const forcePush = async (answer: string) => {
    await page.getByRole("button", { name: "More push actions" }).click();
    await page.getByRole("menuitem", { name: "Force push…" }).click();
    await question.getByRole("button", { name: answer }).click();
  };
  await page.getByRole("button", { name: "Push ↑1" }).click();
  await expect(page.getByRole("alert")).toHaveText("rejected");
  expect(await pushes()).toEqual([false]);
  await forcePush("No");
  await forcePush("Yes");
  await expect.poll(pushes).toEqual([false, true]);
});

for (const [head, name, enabled] of [
  ["## main...origin/main", "Push", false],
  ["## fix", "Publish", true],
] as const) {
  test(`${head}: ${name} is ${enabled ? "on" : "off"}`, async ({ page }) => {
    await launch(page, { projects: [alpha], stdout: { [status]: [head] } });
    await expect(page.getByRole("button", { name, exact: true })).toBeEnabled({ enabled });
  });
}

test("Commit (and Ctrl+Enter) is off without a message; it commits the message whole; git's error shows over the box, the lists stay, an edit clears it; git outputs' tab marks it", async ({
  page,
}) => {
  const message = "--amend";
  await launch(page, {
    projects: [alpha],
    stdout: { [status]: ["## main", "M  src/staged.ts"] },
    stderr: { [`call_git_commit ${message}`]: ["hook failed"] },
  });
  const box = page.getByRole("textbox", { name: "Commit message" });
  await expect(page.getByRole("button", { name: "Commit", exact: true })).toBeDisabled();
  await box.press("Control+Enter");
  await box.fill(message);
  await box.press("Control+Enter");
  await expect(page.getByRole("alert")).toHaveText("hook failed");
  await expect(page.locator(".section-row", { hasText: "staged.ts" })).toBeVisible();
  await expect(box).toHaveValue(message);
  expect((await calls(page, "call_git_commit")).map((args) => args.message)).toEqual([message]);
  await box.fill(`${message} `);
  await expect(page.getByRole("alert")).toBeHidden();
  await page.getByRole("button", { name: "Git outputs" }).click();
  await expect(page.getByRole("tab", { name: /git outputs/ }).getByRole("img", { name: "Failed" })).toBeVisible();
});

test("Group by directory shows a folder tree, folders first; a folder stages whole; view and folds survive a reload", async ({
  page,
}) => {
  await launch(page, {
    projects: [alpha],
    stdout: { [status]: ["## main", "M  src/a.ts", " M src/ui/c.ts", " M src/b.ts", " M README.md"] },
  });
  const folders = page.locator(".git-row > [aria-expanded]");
  const rows = page.locator(".git-row > .section-row");
  const toggle = () => page.getByRole("button", { name: "Group by directory" }).click();
  await expect(page.locator(".git-row .row-secondary", { hasText: "src/ui" })).toHaveCount(1);
  await toggle();
  await expect(rows).toHaveCount(7);
  await expect(rows).toContainText(["▾src", "a.ts", "▾src", "▾ui", "c.ts", "b.ts", "README.md"]);
  await expect(page.locator(".git-row .row-secondary", { hasText: "src" })).toHaveCount(0);
  await folders.nth(1).click();
  await expect(rows).toContainText(["▾src", "a.ts", "▸src", "README.md"]);
  const changesSource = page.locator(".git-row", { has: page.locator("[aria-expanded=false]") });
  await changesSource.hover();
  await changesSource.getByRole("button", { name: "Stage src/" }).click();
  await expect.poll(() => stagings(page)).toContainEqual(["call_git_add", "src"]);
  await page.reload();
  await expect(rows).toHaveCount(4);
  await toggle();
  await expect(folders).toHaveCount(0);
});

test("a file opens at the caret and scroll it was left at; scrolling keeps the new place", async ({ page }) => {
  const key = `file-position:${file}`;
  await launch(
    page,
    { projects: [alpha], files: { [file]: "line\n".repeat(1000) } },
    { [`last-file:${alpha}`]: file, [key]: JSON.stringify({ anchor: 3002, head: 3002, top: 3000 }) },
  );
  const lineNumber = (n: number) =>
    page.locator(".cm-lineNumbers .cm-gutterElement", { hasText: new RegExp(`^${n}$`) });
  await expect(lineNumber(601)).toBeInViewport();
  await expect(lineNumber(598)).not.toBeInViewport();
  const scroller = page.locator(".cm-scroller");
  const before = await scroller.evaluate((element) => element.scrollTop);
  await scroller.hover();
  await page.mouse.wheel(0, 500);
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(before + 250);
  const remembered = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key);
  await expect.poll(async () => (await remembered()).top).toBeGreaterThan(3000);
  expect(await remembered()).toMatchObject({ anchor: 3002, head: 3002 });
});

test("opening a file forgets the oldest remembered positions beyond 2000", async ({ page }) => {
  const position = (time: number) => JSON.stringify({ anchor: 0, head: 0, top: 0, time });
  const seeded = Object.fromEntries(
    Array.from({ length: 2005 }, (_, time) => [`file-position:old-${time}`, position(time)]),
  );
  await launch(page, { projects: [alpha], files: { [file]: "one" } }, { [`last-file:${alpha}`]: file, ...seeded });
  await expect(page.locator(".cm-content")).toContainText("one");
  const stored = (key: string) => page.evaluate((key) => localStorage.getItem(key), key);
  expect(await stored("file-position:old-4")).toBeNull();
  expect(await stored("file-position:old-5")).not.toBeNull();
});

test("the editor cancels a middle press (kept for Declaration or Usages): no WebView2 autoscroll", async ({ page }) => {
  await launch(page, { projects: [alpha], files: { [file]: "one\n" } }, { [`last-file:${alpha}`]: file });
  // Headless Chromium has no autoscroll to see, so the check is the press's default being prevented.
  expect(
    await page
      .locator(".cm-line")
      .first()
      .evaluate(
        (line) => !line.dispatchEvent(new MouseEvent("mousedown", { button: 1, bubbles: true, cancelable: true })),
      ),
  ).toBe(true);
});

test("Tab in the editor indents by the file's own step, the search staying closed", async ({ page }) => {
  await launch(page, { projects: [alpha], files: { [file]: "f {\n    g;\n}\n" } }, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-line").nth(1).click();
  await page.keyboard.press("Tab");
  await expect(page.locator(".cm-line").nth(1)).toHaveText(/^ {8}g;$/);
  await expect(page.locator(".cm-content")).toBeFocused();
});

test("the status line shows the caret, the file's git state, language, indentation and line ending", async ({
  page,
}) => {
  await launch(
    page,
    {
      projects: [alpha],
      files: { [file]: "/**\r\n * a\r\n */\r\nf {\r\n  g {\r\n    h;\r\n  }\r\n}\r\n" },
      stdout: {
        [status]: ["## main", "MM src/main.ts"],
        "call_git_diff_numstat staged": ["24\t10\tsrc/main.ts"],
        call_git_diff_numstat: ["1\t0\tsrc/main.ts"],
      },
    },
    { [`last-file:${alpha}`]: file },
  );
  const parts = page.locator(".panes:not([inert]) .status-line span");
  await expect(parts).toHaveText(["1:1", "staged +24 −10, changed +1 −0", "TypeScript", "2 spaces", "CRLF"]);
  await page.locator(".cm-line").nth(5).click();
  await page.keyboard.press("End");
  await expect(parts.first()).toHaveText("6:7");
});

test("the search pane, the start with no file, lists folders first; a click selects and opens a folder, a double click opens a file", async ({
  page,
}) => {
  const readme = `${alpha}/README.md`;
  await launch(page, { projects: [alpha], files: { [file]: "one\n", [readme]: "# alpha\n" } });
  const rows = searchRows(page);
  await expect(rows).toHaveText(["▸src", "README.md"]);
  await rows.first().click();
  await expect(rows).toHaveText(["▾src", "main.ts", "README.md"]);
  await expect(rows.locator(".icon")).toHaveCount(3);
  await rows.nth(1).click();
  await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
  await expect(preview(page)).toHaveText("one");
  await rows.nth(1).dblclick();
  await expect(searchTree(page)).toBeHidden();
  await expect(page.locator(".cm-content")).toHaveText("one");
  await page.reload();
  await page.locator(".cm-content").press("Shift");
  await page.keyboard.press("Shift");
  await expect(rows).toHaveText(["▾src", "main.ts", "README.md"]);
});

test("the search pane's keys: ↓ / ↑ select and preview, → / ← open and close a folder, Enter or a click on the preview opens; Esc keeps the open file", async ({
  page,
}) => {
  const readme = `${alpha}/README.md`;
  await launch(page, { projects: [alpha], files: { [file]: "one\n", [readme]: "# alpha\n" } });
  const rows = searchRows(page);
  await expect(rows).toHaveText(["▸src", "README.md"]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await expect(rows).toHaveText(["▾src", "main.ts", "README.md"]);
  await page.keyboard.press("ArrowLeft");
  await expect(rows).toHaveText(["▸src", "README.md"]);
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
  await expect(preview(page)).toHaveText("# alpha");
  await page.keyboard.press("Enter");
  await expect(searchTree(page)).toBeHidden();
  await expect(page.locator(".cm-content")).toHaveText("# alpha");
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.keyboard.press("Control+Alt+KeyF");
  await expect(searchBar(page)).toBeFocused();
  await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowRight");
  await expect(rows).toHaveText(["▾src", "main.ts", "README.md"]);
  await page.keyboard.press("ArrowDown");
  await expect(preview(page)).toHaveText("one");
  const crumbs = page.getByRole("region", { name: "Preview" }).getByRole("navigation", { name: "Breadcrumb" });
  await expect(crumbs.locator("span")).toHaveText(["alpha", "src", "main.ts"]);
  await preview(page).click();
  await expect(searchTree(page)).toBeHidden();
  await expect(page.locator(".cm-content")).toHaveText("one");
  await page.keyboard.press("Control+Alt+KeyF");
  await page.keyboard.press("Escape");
  await expect(searchTree(page)).toBeHidden();
  await expect(page.locator(".cm-content")).toHaveText("one");
  await expect(page.locator(".cm-content")).toBeFocused();
});

for (const [view, width, over] of [
  ["stacked", 1600, ".views"],
  ["side by side", 1904, ".editing"],
] as const) {
  test(`${view}: search's results and bar cover the ${over} card, the other card and the terminal keep their place`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await launch(
      page,
      { projects: [alpha], terminals: { [alpha]: ["t7"] }, files: { [file]: "one\n", [`${alpha}/b.ts`]: "two\n" } },
      { [`last-file:${alpha}`]: file },
    );
    const box = async (selector: string) => (await page.locator(`.panes:not([inert]) ${selector}`).boundingBox())!;
    const resizes = () => calls(page, "resize_terminal");
    await waitForSettledShell(page);
    const resized = await resizes();
    const [views, editing] = [await box(".views"), await box(".editing")];
    await page.keyboard.press("Control+Alt+KeyF");
    await expect(searchTree(page)).toBeVisible();
    const [tree, bar] = [await box(".search-tree"), await box(".search-bar")];
    const card = over === ".views" ? views : editing;
    for (const inside of [tree, bar]) {
      expect(inside.x).toBeGreaterThanOrEqual(card.x);
      expect(inside.y).toBeGreaterThanOrEqual(card.y);
      expect(inside.x + inside.width).toBeLessThanOrEqual(card.x + card.width);
      expect(inside.y + inside.height).toBeLessThanOrEqual(card.y + card.height);
    }
    expect(await box(".views")).toEqual(views);
    expect(await box(".editing")).toEqual(editing);
    expect(await resizes()).toEqual(resized);
    if (over === ".views") {
      await searchRows(page).nth(2).click();
      await expect(page.locator(".panes:not([inert]) .editing").getByRole("region", { name: "Preview" })).toContainText(
        "two",
      );
    }
    await page.keyboard.press("Escape");
    await expect(searchTree(page)).toBeHidden();
    await expect(page.locator(".cm-content")).toHaveText("one");
    await expect(page.locator(".cm-content")).toBeFocused();
  });
}

test("stacked: search uncovers the terminal while it has the keys (Ctrl+Enter), covering it again from the bar", async ({
  page,
}) => {
  await launch(
    page,
    { projects: [alpha], terminals: { [alpha]: ["t7"] }, files: { [file]: "one\n" } },
    { [`last-file:${alpha}`]: file, [`focused-shell:${alpha}`]: "t7" },
  );
  await page.setViewportSize({ width: 1600, height: 1000 });
  const searchCovers = () =>
    page.evaluate(() => {
      const { x, y, width, height } = document.querySelector(".panes:not([inert]) .views")!.getBoundingClientRect();
      return !!document.elementFromPoint(x + width / 2, y + height / 2)?.closest(".search-results");
    });
  await page.keyboard.press("Control+Shift+KeyF");
  await page.keyboard.type("one");
  await expect(commandLine(page)).toHaveValue("call_rg one");
  await expect.poll(searchCovers).toBe(true);
  await page.keyboard.press("Control+Enter");
  await expect(page.locator(".xterm-helper-textarea")).toBeFocused();
  await expect.poll(searchCovers).toBe(false);
  await searchBar(page).click();
  await expect.poll(searchCovers).toBe(true);
});

test("a file read once Ctrl+Enter left the search for the shell leaves the shell the keys", async ({ page }) => {
  await launch(
    page,
    { projects: [alpha], terminals: { [alpha]: ["t7"] }, files: { [file]: "one\n" }, heldFiles: true },
    { [`last-file:${alpha}`]: file },
  );
  await waitForSettledShell(page);
  await page.keyboard.press("Control+Shift+KeyF");
  await page.keyboard.type("one");
  await expect(commandLine(page)).toHaveValue("call_rg one");
  await page.keyboard.press("Control+Enter");
  await expect(page.locator(".xterm-helper-textarea")).toBeFocused();
  await page.evaluate(() => window.releaseFiles());
  await expect(page.locator(".cm-content")).toHaveText("one");
  await expect(page.locator(".xterm-helper-textarea")).toBeFocused();
});

for (const [width, right] of [
  [1280, ".minimap"],
  [960, ".editing"],
] as const) {
  test(`split at ${width} px: the cards reach the window's right edge, stacked and in tabs`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await launch(
      page,
      { projects: [alpha], terminals: { [alpha]: ["t7"] }, files: { [file]: "one\n" } },
      { [`last-file:${alpha}`]: file },
    );
    const gap = async (selector: string) => {
      const card = (await page.locator(`.panes:not([inert]) ${selector}`).boundingBox())!;
      return width - card.x - card.width;
    };
    await expect.poll(() => gap(right)).toBe(6);
    await expect.poll(() => gap(".views")).toBe(6);
    await page.getByRole("button", { name: /^Tabs \(/ }).click();
    await expect.poll(() => gap(".editing")).toBe(6);
  });
}

test("narrow: the sidebar's tabs stay inside it", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 700 });
  await launch(page, { projects: [alpha], terminals: { [alpha]: ["t7"] } });
  const sidebar = (await page.locator(".panes:not([inert]) .sidebar").boundingBox())!;
  const tabs = page.locator(".panes:not([inert]) .sidebar-halves .tab");
  await expect(tabs.first()).toBeVisible();
  for (const each of await tabs.all()) {
    const { x, width } = (await each.boundingBox())!;
    expect(x + width).toBeLessThanOrEqual(sidebar.x + sidebar.width);
  }
});

test("the tabs view keeps search over the editor: the terminal's card isn't shown", async ({ page }) => {
  await launch(
    page,
    { projects: [alpha], files: { [file]: "one\n" } },
    { [`last-file:${alpha}`]: file, "split-view": '"tabs"' },
  );
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.keyboard.press("Control+Alt+KeyF");
  const [tree, editing] = await Promise.all([
    searchTree(page).boundingBox(),
    page.locator(".panes:not([inert]) .editing").boundingBox(),
  ]);
  expect(tree!.x).toBeGreaterThanOrEqual(editing!.x);
  expect(tree!.x + tree!.width).toBeLessThanOrEqual(editing!.x + editing!.width);
});

test("Ctrl+F searches in the file: its matches listed and highlighted, the first after the caret selected; ↓ / ↑ step, Esc puts the caret back, Enter stays at the match", async ({
  page,
}) => {
  await launch(
    page,
    { projects: [alpha], files: { [file]: "one two\none\nthree one\n" } },
    { [`last-file:${alpha}`]: file },
  );
  await expect(page.locator(".search-bar")).toBeVisible();
  // Read together: the code font's arrival changes both.
  const [bar, pane] = await page.evaluate(() =>
    [".search-bar", ".editing"].map((selector) => document.querySelector(selector)!.clientWidth),
  );
  expect(bar).toBe(pane);
  await page.locator(".cm-content").press("End");
  await page.keyboard.press("Control+KeyF");
  await expect(searchBar(page)).toBeFocused();
  await expect(page.getByRole("tab", { name: "In file", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.type("ONE");
  await expect(searchRows(page)).toHaveText(["1one two", "2one", "3three one"]);
  await expect(page.locator(".cm-search-match")).toHaveCount(3);
  const count = page.locator(".search-bar .count");
  await expect(count).toHaveText("2 / 3");
  await page.keyboard.press("ArrowDown");
  await expect(count).toHaveText("3 / 3");
  await page.keyboard.press("ArrowUp");
  await expect(count).toHaveText("2 / 3");
  await page.keyboard.press("Alt+KeyC");
  await expect(count).toHaveText("No results");
  await page.keyboard.press("Escape");
  await expect(searchTree(page)).toBeHidden();
  await expect(page.locator(".cm-search-match")).toHaveCount(0);
  await page.keyboard.type("X");
  await expect(page.locator(".cm-line")).toHaveText(["one twoX", "one", "three one", ""]);
  await page.keyboard.press("Control+KeyF");
  await page.keyboard.press("Alt+KeyC");
  await page.keyboard.press("ArrowDown");
  await expect(count).toHaveText("3 / 3");
  await page.keyboard.press("Enter");
  await expect(searchTree(page)).toBeHidden();
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.keyboard.type("X");
  await expect(page.locator(".cm-line")).toHaveText(["one twoX", "one", "three X", ""]);
  await expect(page.locator(".cm-search-match")).toHaveCount(2);
  await page.keyboard.type("one");
  await expect(page.locator(".cm-search-match")).toHaveCount(3);
  await page.getByRole("button", { name: "Clear the search" }).click();
  await expect(searchBar(page)).toHaveValue("");
  await expect(page.locator(".cm-search-match")).toHaveCount(0);
  await expect(page.locator(".cm-content")).toBeFocused();
});

test("In file finds again when the file changes on disk under the bar", async ({ page }) => {
  await launch(page, { projects: [alpha], files: { [file]: "one\n" } }, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-content").press("Control+KeyF");
  await page.keyboard.type("one");
  await expect(page.locator(".search-bar .count")).toHaveText("1 / 1");
  await page.evaluate(
    ([alpha, file]) => {
      window.scenario.files![file] = "one\none\none\n";
      window.emit("files-changed", { cwd: alpha, folders: ["src"] });
    },
    [alpha, file] as const,
  );
  await expect(page.locator(".search-bar .count")).toHaveText(/\/ 3$/);
  await expect(page.locator(".cm-search-match")).toHaveCount(3);
});

test("In file's matches follow a change under the bar without moving the caret", async ({ page }) => {
  await launch(page, { projects: [alpha], files: { [file]: "one\none\n" } }, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-content").press("Control+KeyF");
  await page.keyboard.type("one");
  await page.keyboard.press("ArrowDown");
  const count = page.locator(".search-bar .count");
  await expect(count).toHaveText("2 / 2");
  await page.evaluate(
    ([alpha, file]) => {
      window.scenario.files![file] = "one\none\none\n";
      window.emit("files-changed", { cwd: alpha, folders: ["src"] });
    },
    [alpha, file] as const,
  );
  await expect(count).toHaveText("2 / 3");
  await page.keyboard.press("ArrowDown");
  await expect(count).toHaveText("3 / 3");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await page.keyboard.type("X");
  await expect(page.locator(".cm-line")).toHaveText(["one", "X", "one", ""]);
});

test("a selection fills the query: Ctrl+Shift+F searches it in files, Alt+C turns match case on", async ({ page }) => {
  await launch(page, { projects: [alpha], files: { [file]: "one two\n" } }, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-content").press("Shift+End");
  await page.keyboard.press("Control+Shift+KeyF");
  await expect(searchBar(page)).toHaveValue("one two");
  await expect(page.getByRole("tab", { name: "In files" })).toHaveAttribute("aria-selected", "true");
  await expect(commandLine(page)).toHaveValue("call_rg 'one two'");
  await page.keyboard.press("Alt+KeyC");
  await expect(page.getByRole("button", { name: "Match case" })).toHaveAttribute("aria-pressed", "true");
  await expect(commandLine(page)).toHaveValue("call_rg 'one two' matchCase");
});

test("the command line sets the query and options; a flag the mode doesn't show runs nothing; Ctrl+Enter writes it into the shell", async ({
  page,
}) => {
  await launch(
    page,
    { projects: [alpha], terminals: { [alpha]: ["t7"] }, files: { [file]: "one\n" } },
    { [`last-file:${alpha}`]: file, [`focused-shell:${alpha}`]: "t7" },
  );
  await page.keyboard.press("Control+Shift+KeyF");
  await page.keyboard.type("one");
  await expect(commandLine(page)).toHaveValue("call_rg one");
  await commandLine(page).fill("call_rg 'two words' matchCase");
  await expect(searchBar(page)).toHaveValue("two words");
  await expect(page.getByRole("button", { name: "Match case" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => calls(page, "call_rg")).toContainEqual(expect.objectContaining({ query: "two words" }));
  await commandLine(page).fill("call_rg two --pre=calc.exe");
  await expect(commandLine(page)).toHaveAttribute("aria-invalid", "true");
  await expect(searchBar(page)).toHaveClass("unsupported");
  const runs = (await calls(page, "call_rg")).length;
  await page.keyboard.press("Control+Enter");
  await expect
    .poll(() => calls(page, "write_terminal"))
    .toContainEqual({ id: "t7", data: "call_rg two --pre=calc.exe" });
  expect(await calls(page, "call_rg")).toHaveLength(runs);
  await searchBar(page).fill("three");
  await expect(commandLine(page)).toHaveValue("call_rg three matchCase");
});

test("the files tree opens where it was left, after a search, Esc, a reload and folders opened above; a button scrolls it to the open file", async ({
  page,
}) => {
  const names = Array.from({ length: 100 }, (_, index) => `${100 + index}.ts`);
  const outside = `${alpha}-library/other.ts`;
  const paths = ["docs", "lib", "src"].flatMap((folder) => names.map((name) => `${alpha}/${folder}/${name}`));
  await launch(
    page,
    { projects: [alpha], files: { ...Object.fromEntries(paths.map((path) => [path, "one\n"])), [outside]: "outside" } },
    { [`last-file:${alpha}`]: `${alpha}/src/150.ts` },
  );
  const tree = searchTree(page);
  const row = (path: string) => tree.locator(`[data-key="${path}"]`);
  const firstInView = () =>
    tree.evaluate((element) => {
      const { left, top } = element.getBoundingClientRect();
      return document
        .elementFromPoint(left + 40, top + 12)
        ?.closest("[data-key]")
        ?.getAttribute("data-key");
    });
  const scrollTop = () => tree.evaluate((element) => element.scrollTop);
  await page.keyboard.press("Control+Alt+KeyF");
  await row("lib").click();
  await expect(row("lib/199.ts")).toBeAttached();
  await tree.hover();
  await page.mouse.wheel(0, 2000);
  await expect.poll(scrollTop).toBe(1000);
  const left = await firstInView();
  expect(left).toMatch(/^lib\//);

  await page.keyboard.type("1");
  await expect(tree.locator("[data-key]")).toHaveCount(0);
  await page.keyboard.press("Backspace");
  await expect.poll(firstInView).toBe(left);
  await page.keyboard.press("Escape");
  await expect(tree).toBeHidden();
  await page.keyboard.press("Control+Alt+KeyF");
  await expect.poll(firstInView).toBe(left);

  await page.evaluate(
    (key) => localStorage.setItem(key, JSON.stringify(["docs", "lib", "src"])),
    `files-expanded:${alpha}`,
  );
  await page.reload();
  await expect(page.locator(".cm-content")).toHaveText("one");
  await page.keyboard.press("Control+Alt+KeyF");
  await expect.poll(firstInView).toBe(left);
  await expect.poll(scrollTop).toBeGreaterThan(2000);

  await page.mouse.wheel(0, -20000);
  await expect.poll(scrollTop).toBe(0);
  await row("docs").click();
  await expect(row("src/150.ts")).not.toBeInViewport();
  const showOpenFile = page.getByRole("button", { name: "Show the open file in the tree" });
  await showOpenFile.click();
  await expect(row("src/150.ts")).toBeInViewport();
  await expect(row("src/150.ts")).toHaveAttribute("aria-current", "true");
  await expect(searchBar(page)).toBeFocused();
  await row("src/150.ts").hover();
  await page.mouse.wheel(0, -20000);
  await expect.poll(scrollTop).toBe(0);
  await row("lib").click();
  await row("src").click();
  await expect(row("src/150.ts")).toHaveCount(0);
  await showOpenFile.click();
  await expect(row("src/150.ts")).toBeInViewport();
  await page.keyboard.type("1");
  await expect(showOpenFile).toHaveCount(0);
  await page.keyboard.press("Backspace");
  await expect(showOpenFile).toBeVisible();
  // After launch's own script, which stores the first file again at each load.
  await page.addInitScript(([key, path]) => localStorage.setItem(key!, path!), [`last-file:${alpha}`, outside]);
  await page.reload();
  await expect(page.locator(".cm-content")).toHaveText("outside");
  await page.keyboard.press("Control+Alt+KeyF");
  await expect(row("src")).toBeAttached();
  await expect(showOpenFile).toHaveCount(0);
});

test("the files tree: a button collapses it all; checkboxes hide the git-ignored and what's outside the active modules, never the open file, and stay after a reload", async ({
  page,
}) => {
  const paths = [
    ".git/HEAD",
    ".tasks/one.md",
    "docs/guide.md",
    "node_modules/library/index.js",
    "node_modules/other.js",
    "services/billing/main.go",
    "services/orders/.git",
    "services/orders/internal/order.go",
    "go.work",
  ];
  await launch(
    page,
    {
      projects: [alpha],
      files: Object.fromEntries(paths.map((path) => [`${alpha}/${path}`, "one\n"])),
      workspaces: [{ kind: "go", active: ["services/orders"], inactive: ["services/billing"], required: [] }],
      stdout: {
        "call_git_check_ignore .git/ .tasks/ docs/ node_modules/ services/ go.work": [".tasks/", "node_modules/"],
      },
    },
    { [`last-file:${alpha}`]: `${alpha}/services/orders/internal/order.go` },
  );
  const shownPaths = () => searchRows(page).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-key")));
  const row = (path: string) => searchTree(page).locator(`[data-key="${path}"]`);
  const hide = (name: string) => page.getByRole("group", { name: "Hide" }).getByRole("checkbox", { name });
  const root = [".git", ".tasks", "docs", "node_modules", "services", "go.work"];
  await page.keyboard.press("Control+Alt+KeyF");
  await expect(row("services/orders/internal/order.go")).toBeVisible();
  await page.getByRole("button", { name: "Collapse all folders" }).click();
  await expect.poll(shownPaths).toEqual(root);
  await expect(searchBar(page)).toBeFocused();

  await hide("git-ignored").click();
  await expect.poll(shownPaths).toEqual(["docs", "services", "go.work"]);
  await expect(searchBar(page)).toBeFocused();
  await hide("outside active modules").click();
  await expect.poll(shownPaths).toEqual(["services", "go.work"]);
  await row("services").click();
  await row("services/orders").click();
  await row("services/orders/internal").click();
  const active = ["services", "services/orders", "services/orders/internal", "services/orders/internal/order.go"];
  await expect.poll(shownPaths).toEqual([...active, "go.work"]);

  await page.addInitScript(
    ([key, path]) => localStorage.setItem(key!, path!),
    [`last-file:${alpha}`, `${alpha}/node_modules/library/index.js`],
  );
  await page.reload();
  await expect(page.locator(".cm-content")).toHaveText("one");
  await page.keyboard.press("Control+Alt+KeyF");
  await expect(hide("git-ignored")).toBeChecked();
  const open = ["node_modules", "node_modules/library", "node_modules/library/index.js"];
  await expect.poll(shownPaths).toEqual([...open, ...active, "go.work"]);
  await row("node_modules").hover();
  await page.getByRole("button", { name: "Include node_modules in searches" }).click();
  await hide("outside active modules").click();
  await page.getByRole("button", { name: "Collapse all folders" }).click();
  await expect.poll(shownPaths).toEqual(["docs", "node_modules", "services", "go.work"]);
  await row("node_modules").click();
  await expect(row("node_modules/other.js")).toBeVisible();
  await hide("git-ignored").click();
  await expect(row(".tasks")).toBeVisible();
  await page.keyboard.type("1");
  await expect(page.getByRole("group", { name: "Hide" })).toHaveCount(0);
});

test("Files dims what git ignores, and everything inside an ignored folder", async ({ page }) => {
  const readme = `${alpha}/README.md`;
  const checkIgnore = "call_git_check_ignore src/ README.md";
  await launch(page, {
    projects: [alpha],
    files: { [file]: "one\n", [readme]: "# alpha\n" },
    stdout: { [checkIgnore]: ["src/"] },
  });
  const rows = searchRows(page);
  await rows.first().click();
  await expect(rows).toHaveText(["▾src", "main.ts", "README.md"]);
  await expect(rows).toHaveClass([/ignored/, /ignored/, /^section-row$/]);
  expect(await calls(page, "call_git_check_ignore")).toHaveLength(1);
});

test("Files colours rows by git status; a folder holding changes shows as modified; a changed file says when", async ({
  page,
}) => {
  await launch(page, {
    projects: [alpha],
    files: { [file]: "one\n", [`${alpha}/new.ts`]: "x\n", [`${alpha}/README.md`]: "# alpha\n" },
    stdout: { [status]: ["## main", " M src/main.ts", "?? new.ts"] },
  });
  const rows = searchRows(page);
  await rows.first().click();
  await expect(rows).toHaveText(["▾src", "main.tsmodified 2 hours ago", "new.tsmodified 2 hours ago", "README.md"]);
  for (const [row, letter] of [
    [0, "M"],
    [1, "M"],
    [2, "U"],
  ] as const) {
    await expect(rows.nth(row)).toHaveAttribute("data-status", letter);
  }
  await expect(rows.nth(3)).not.toHaveAttribute("data-status");
});

test("a file row's menu deletes it once asked, saying when it's untracked; a folder's has no Delete", async ({
  page,
}) => {
  await launch(page, {
    projects: [alpha],
    files: { [file]: "one\n", [`${alpha}/new.ts`]: "x\n", [`${alpha}/README.md`]: "# alpha\n" },
    stdout: { [status]: ["## main", "?? new.ts"] },
  });
  const rows = searchRows(page);
  const remove = page.getByRole("menuitem", { name: "Delete…" });
  const question = page.getByRole("dialog");
  await rows.filter({ hasText: "README.md" }).click({ button: "right" });
  await remove.click();
  await expect(question).toContainText("git can bring it back.");
  await page.keyboard.press("Escape");
  expect(await calls(page, "delete_file")).toEqual([]);
  await rows.filter({ hasText: "new.ts" }).click({ button: "right" });
  await remove.click();
  await expect(question).toContainText("It's untracked: nothing can bring it back.");
  await question.getByRole("button", { name: "Yes" }).click();
  await expect.poll(() => calls(page, "delete_file")).toEqual([{ root: alpha, path: "new.ts" }]);
  await rows.first().click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Copy name" })).toBeVisible();
  await expect(remove).toHaveCount(0);
});

test("a file row's delete says what git can't bring back", async ({ page }) => {
  await launch(page, {
    projects: [alpha],
    files: { [`${alpha}/changed.ts`]: "x\n", [`${alpha}/ignored.ts`]: "x\n" },
    stdout: { [status]: ["## main", " M changed.ts"] },
    stderr: { "call_git_ls_files ignored.ts": ["error: pathspec 'ignored.ts' did not match any file(s) known to git"] },
  });
  const question = page.getByRole("dialog");
  for (const [name, loss] of [
    ["changed.ts", "the changes since are lost"],
    ["ignored.ts", "git doesn't keep it: nothing can bring it back."],
  ] as const) {
    await searchRows(page).filter({ hasText: name }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    await expect(question).toContainText(loss);
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
  }
});

/* main.ts open and Files searching: what the rows hold, the selected one, and what the count says. */
async function searchAlpha(page: Page, scenario: Partial<Scenario> = {}) {
  const files = { [file]: "one\n", [`${alpha}/src/other.ts`]: "two\n", [`${alpha}/README.md`]: "# alpha\n" };
  const stdout = { "call_fd_fzf ts": ["src/main.ts", "src/other.ts"], "call_fd_fzf main": ["src/main.ts"] };
  await launch(page, { projects: [alpha], files, stdout, ...scenario }, { [`last-file:${alpha}`]: file });
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.keyboard.press("Control+Alt+KeyF");
  await expect(searchTree(page).locator('[data-key="src/main.ts"]')).toBeVisible();
  return {
    keys: () => searchRows(page).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-key"))),
    row: (key: string) => searchTree(page).locator(`[data-key="${key}"]`),
    selected: searchTree(page).locator('[aria-current="true"]'),
    count: page.locator(".panes:not([inert]) .search-bar").getByRole("status"),
  };
}

test("a search counts its results; one with none says so, selects nothing and Enter stays; reopened, Files starts empty", async ({
  page,
}) => {
  const { count, selected, row } = await searchAlpha(page);
  await searchBar(page).fill("ts");
  await expect(count).toHaveText("2 results");
  await expect(searchBar(page)).toHaveAttribute(
    "aria-activedescendant",
    (await row("src/main.ts").getAttribute("id"))!,
  );
  await searchBar(page).fill("nothing");
  await expect(count).toHaveText("No results");
  await expect(searchTree(page).locator(".section-note")).toHaveText("No results");
  await expect(selected).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(searchTree(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(searchTree(page)).toBeHidden();
  await page.keyboard.press("Control+Alt+KeyF");
  await expect(searchBar(page)).toHaveValue("");
  await expect(row("src/main.ts")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.keyboard.press("Control+KeyF");
  await page.getByRole("button", { name: "Regex" }).click();
  await searchBar(page).fill("(");
  await expect(count).toHaveText("Invalid regex");
});

test("a result's folder closes and opens again; a new search shows every result", async ({ page }) => {
  const { keys, row } = await searchAlpha(page);
  await searchBar(page).fill("ts");
  await expect.poll(keys).toEqual(["src", "src/main.ts", "src/other.ts"]);
  await row("src").click();
  await expect.poll(keys).toEqual(["src"]);
  await searchBar(page).fill("main");
  await expect.poll(keys).toEqual(["src", "src/main.ts"]);
  await page.getByRole("button", { name: "Collapse all folders" }).click();
  await expect.poll(keys).toEqual(["src"]);
  await expect(row("src")).toHaveAttribute("aria-current", "true");
});

test("a folder searched alone shows only its rows; clearing the text keeps it, Esc or its × leaves it", async ({
  page,
}) => {
  const { keys, row } = await searchAlpha(page);
  const folder = page.locator(".search-bar .folder");
  const scope = async () => {
    await row("src").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Search in this folder" }).click();
    await expect(folder).toContainText("src");
  };
  await scope();
  await expect.poll(keys).toEqual(["src/main.ts", "src/other.ts"]);
  await searchBar(page).fill("nothing");
  await expect(searchTree(page).locator(".section-note")).toHaveText("No results in src");
  await searchBar(page).fill("");
  await expect(folder).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(folder).toHaveCount(0);
  await expect.poll(keys).toContain("README.md");
  await scope();
  await page.getByRole("button", { name: "Search the whole project" }).click();
  await expect(folder).toHaveCount(0);
  await expect(searchBar(page)).toBeFocused();
});

test("the files tree by the keys alone: ←/→ fold and climb, Home/End, Alt+A, Alt+O, Alt+G; a hidden row isn't kept selected", async ({
  page,
}) => {
  const { keys, row, selected } = await searchAlpha(page, {
    files: { [file]: "one\n", [`${alpha}/src/other.ts`]: "two\n", [`${alpha}/out/built.js`]: "x\n" },
    stdout: { "call_git_check_ignore out/ src/": ["out/"] },
  });
  const press = async (key: string, expected: string) => {
    await page.keyboard.press(key);
    await expect(selected).toHaveAttribute("data-key", expected);
  };
  await press("ArrowLeft", "src");
  await press("ArrowLeft", "src");
  await expect(row("src")).toHaveAttribute("aria-expanded", "false");
  await press("ArrowRight", "src");
  await expect(row("src/main.ts")).toBeVisible();
  await press("ArrowRight", "src/main.ts");
  await press("End", "src/other.ts");
  await press("PageUp", "out");
  await press("PageDown", "src/other.ts");
  await press("Alt+KeyA", "src");
  await expect.poll(keys).toEqual(["out", "src"]);
  await press("Alt+KeyO", "src/main.ts");
  await press("Home", "out");
  await page.keyboard.press("Alt+KeyG");
  await expect(row("out")).toHaveCount(0);
  await expect(selected).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(searchTree(page)).toBeVisible();
});

test("a new file opens, one over another is refused in words, and renaming the open file's folder keeps it open", async ({
  page,
}) => {
  const { row } = await searchAlpha(page);
  const answer = async (name: string) => {
    await page.getByRole("dialog").getByRole("textbox").fill(name);
    await page.keyboard.press("Enter");
  };
  await page.keyboard.press("Alt+KeyN");
  await answer("other.ts");
  await expect(page.locator(".search-results").getByRole("alert")).toContainText("The file exists");
  await page.keyboard.press("Alt+KeyN");
  await answer("fresh.ts");
  await expect.poll(async () => (await calls(page, "create_path")).at(-1)).toMatchObject({ path: "src/fresh.ts" });
  await expect(searchTree(page)).toBeHidden();
  await page.keyboard.press("Control+Alt+KeyF");
  await row("src").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  await answer("source");
  await expect.poll(() => calls(page, "rename_path")).toMatchObject([{ from: "src", to: "source" }]);
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), `last-file:${alpha}`))
    .toContain("source/fresh.ts");
});

test("a row's history goes into a new shell when none is shown", async ({ page }) => {
  const { row } = await searchAlpha(page);
  await row("src/main.ts").click({ button: "right" });
  await page.getByRole("menuitem", { name: "File history" }).click();
  await expect
    .poll(async () => (await calls(page, "write_terminal")).at(-1))
    .toMatchObject({ data: "git log --follow -- src/main.ts" });
});

test("without fzf the files still show; the line under the preview sizes it, and a reload keeps the size", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], files: { [file]: "one\n" }, notOnPath: ["fzf"] });
  await expect(searchRows(page)).toHaveText(["▸src"]);
  const preview = page.locator(".panes:not([inert]) .search-pane > .preview");
  const before = (await preview.boundingBox())!;
  const line = (await page.locator(".panes:not([inert]) .search-split").boundingBox())!;
  await page.mouse.move(line.x + 50, line.y + 2);
  await page.mouse.down();
  await page.mouse.move(line.x + 50, before.y + 200);
  await page.mouse.up();
  await expect.poll(async () => Math.round((await preview.boundingBox())!.height)).toBe(200);
  await page.reload();
  await expect.poll(async () => Math.round((await preview.boundingBox())!.height)).toBe(200);
});

test("the files tree first opens on the open file", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const names = Array.from({ length: 100 }, (_, index) => `${alpha}/src/${100 + index}.ts`);
  const { row } = await searchAlpha(page, {
    files: { [file]: "one\n", ...Object.fromEntries(names.map((name) => [name, "x\n"])) },
  });
  await expect(row("src/main.ts")).toBeInViewport();
});

test("an ignored folder's toggle has the search look into it: it and what it holds lose the dimming", async ({
  page,
}) => {
  await launch(page, {
    projects: [alpha],
    files: { [file]: "one\n", [`${alpha}/.tasks/remaining.md`]: "x\n" },
    stdout: { "call_git_check_ignore .tasks/ src/": [".tasks/"] },
  });
  const rows = searchRows(page);
  await rows.first().click();
  await expect(rows).toHaveText(["▾.tasks", "remaining.md", "▸src"]);
  await expect(rows).toHaveClass([/ignored/, /ignored/, "section-row"]);
  const toggle = page.getByRole("button", { name: "Include .tasks in searches" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(rows).toHaveClass(["section-row", "section-row", "section-row"]);
  expect(await calls(page, "set_searched")).toEqual([{ root: alpha, folder: ".tasks", searched: true }]);
  await expect(searchBar(page)).toBeFocused();
});

test("a module's toggle leaves it out of the searches at once, and of its language server once the user restarts it", async ({
  page,
}) => {
  const [orders, billing] = ["services/orders", "services/billing"] as const;
  await launch(
    page,
    {
      projects: [alpha],
      files: { [`${alpha}/${orders}/main.go`]: "package main\n", [`${alpha}/${billing}/main.go`]: "package main\n" },
      workspaces: [{ kind: "go", active: [billing, orders], inactive: [], required: [] }],
      languageServer: {},
    },
    { [`last-file:${alpha}`]: `${alpha}/${orders}/main.go` },
  );
  const status = page.locator(".panes:not([inert]) .status-line");
  await expect(status.locator(".language-server")).toHaveText("go server: ready");
  await page.keyboard.press("Control+Alt+f");
  const line = page.getByRole("group", { name: "Go modules" });
  await expect(line).toContainText("2/2 active");
  const allModules = page.getByRole("button", { name: "Search the inactive modules too" });
  await expect(allModules).toHaveCount(0);

  const toggle = page.getByRole("button", { name: `Go module ${billing}` });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(line).toContainText("1/2 active");
  await expect(searchBar(page)).toBeFocused();
  await searchBar(page).fill("main");
  await expect.poll(() => calls(page, "call_fd_fzf")).toMatchObject([{ query: "main", allModules: false }]);
  await allModules.click();
  await expect.poll(async () => (await calls(page, "call_fd_fzf")).at(-1)).toMatchObject({ allModules: true });
  await searchBar(page).fill("");
  await line.getByRole("button", { name: "Deactivate all" }).click();
  await expect(line).toContainText("0/2 active");
  await line.getByRole("button", { name: "Activate all", exact: true }).click();
  await expect(line).toContainText("2/2 active");
  await toggle.click();
  await expect
    .poll(async () => (await calls(page, "set_active_modules")).map(({ modules }) => modules))
    .toEqual([[orders], [], null, [orders]]);

  await page.keyboard.press("Escape");
  await expect(status).toContainText("active modules changed");
  expect(await calls(page, "stop_language_server")).toEqual([]);
  await status.getByRole("button", { name: "Restart now" }).click();
  await expect.poll(async () => (await calls(page, "start_language_server")).length).toBe(2);
  await expect(status).not.toContainText("active modules changed");

  // Another window's worktree of the project.
  await page.evaluate((root) => {
    const tauri = window as unknown as { __TAURI_INTERNALS__: { invoke(command: string, args: object): unknown } };
    return tauri.__TAURI_INTERNALS__.invoke("set_active_modules", { root, kind: "go", modules: null });
  }, alpha);
  await expect(status).toContainText("active modules changed");
  await page.keyboard.press("Control+Alt+f");
  await expect(line).toContainText("2/2 active");
});

test("a row's menu adds it to the project's exclude lists and removes it", async ({ page }) => {
  await launch(page, {
    projects: [alpha],
    files: { [file]: "one\n" },
    excludes: [
      { list: "gitignore", file: ".gitignore", excluded: false },
      { list: "ruff", file: "pyproject.toml", excluded: true },
    ],
  });
  const choose = async (name: string) => {
    await searchRows(page).first().click({ button: "right" });
    await page.getByRole("menuitem", { name }).click();
  };
  await choose("Add to .gitignore");
  await choose("Remove from Ruff's excludes (pyproject.toml)");
  await expect
    .poll(() => calls(page, "set_excluded"))
    .toEqual([
      { root: alpha, path: "src", list: "gitignore", excluded: true },
      { root: alpha, path: "src", list: "ruff", excluded: false },
    ]);
});

test("an ignore rule change asks git again in the folders below it only", async ({ page }) => {
  const readme = `${alpha}/README.md`;
  const checkIgnore = "call_git_check_ignore";
  const [checkRoot, checkSource] = [`${checkIgnore} src/ README.md`, `${checkIgnore} src/main.ts`] as const;
  await launch(page, { projects: [alpha], files: { [file]: "one\n", [readme]: "# alpha\n" }, stdout: {} });
  const rows = searchRows(page);
  await rows.first().click();
  await expect(rows).toHaveText(["▾src", "main.ts", "README.md"]);
  await expect(rows.and(page.locator(".ignored"))).toHaveCount(0);
  const checks = async () => (await calls(page, checkIgnore)).length;
  const before = await checks();
  await page.evaluate(
    ([alpha, checkRoot, checkSource]) => {
      window.scenario.stdout![checkRoot] = ["README.md"];
      window.scenario.stdout![checkSource] = ["src/main.ts"];
      window.emit("ignore-changed", { cwd: alpha, folders: ["src"] });
    },
    [alpha, checkRoot, checkSource] as const,
  );
  await expect(rows).toHaveClass(["section-row", /ignored/, "section-row"]);
  expect(await checks()).toBe(before + 1);
  await page.evaluate((alpha) => window.emit("ignore-changed", { cwd: alpha, folders: [""] }), alpha);
  await expect(rows).toHaveClass(["section-row", /ignored/, /ignored/]);
  expect(await checks()).toBe(before + 3);
});

test("the watcher refreshes the search tree, Git and an unedited editor; a deleted file closes to the search", async ({
  page,
}) => {
  await launch(
    page,
    { projects: [alpha], files: { [file]: "one\n" }, stdout: { [status]: ["## main"] } },
    { [`last-file:${alpha}`]: file },
  );
  const rows = searchRows(page);
  await expect(page.locator(".cm-content")).toHaveText("one");
  await page.keyboard.press("Control+Alt+KeyF");
  await expect(rows).toHaveText(["▾src", "main.ts"]);
  expect(await calls(page, "watch")).toEqual([{ cwd: alpha }]);
  await page.evaluate(
    ([alpha, status]) => {
      window.scenario.files![`${alpha}/README.md`] = "";
      window.scenario.stdout![status] = ["## main", "?? README.md"];
    },
    [alpha, status] as const,
  );
  await page.evaluate((alpha) => window.emit("files-changed", { cwd: alpha, folders: [""] }), alpha);
  await expect(rows).toHaveText(["▾src", "main.ts", "README.md"]);
  await page.keyboard.press("Escape");
  await page.evaluate((alpha) => window.emit("git-changed", alpha), alpha);
  await expect(page.locator(".git-row", { hasText: "README.md" })).toHaveCount(1);
  // Git's change and another folder's don't re-read the file; its own folder's does.
  await page.waitForTimeout(1100); // past the refresh gap: what was pending is done
  await page.evaluate(
    ([alpha, file]) => {
      window.scenario.files![file] = "zero\none\n";
      window.emit("git-changed", alpha);
      window.emit("files-changed", { cwd: alpha, folders: ["docs"] });
    },
    [alpha, file] as const,
  );
  await page.waitForTimeout(300);
  await expect(page.locator(".cm-content")).toHaveText("one");
  await page.evaluate((alpha) => window.emit("files-changed", { cwd: alpha, folders: ["src"] }), alpha);
  await expect(page.locator(".cm-line")).toHaveText(["zero", "one", ""]);
  // Its folder renamed: only the folder above reports it.
  await page.evaluate(
    ([alpha, file]) => {
      delete window.scenario.files![file];
      window.emit("files-changed", { cwd: alpha, folders: [""] });
    },
    [alpha, file] as const,
  );
  await expect(searchTree(page)).toBeVisible();
  await expect(page.locator(".search-pane .problem")).toHaveCount(0);
});

const visitedAt = (path: string, minutesAgo: number) => {
  return { path, offset: 0, line: 1, column: 1, text: "", time: Date.now() - minutesAgo * 60_000 };
};

test("the open file deleted: the last visited one that's left opens, without taking the keys from a shell; so when it's found gone at launch", async ({
  page,
}) => {
  const [first, second] = [`${alpha}/src/first.ts`, `${alpha}/src/second.ts`];
  await launch(
    page,
    {
      projects: [alpha],
      files: { [first]: "one\n", [second]: "two\n", [file]: "three\n" },
      terminals: { [alpha]: ["t7"] },
    },
    {
      [`last-file:${alpha}`]: file,
      [`caret-history:${alpha}`]: JSON.stringify({
        entries: [visitedAt(first, 8), visitedAt(second, 2), visitedAt(file, 0)],
        index: 2,
      }),
    },
  );
  const text = page.locator(".cm-line").first();
  await expect(text).toHaveText("three");
  const shell = page.locator(".panes:not([inert]) .layer:not([hidden]) .xterm-helper-textarea");
  await shell.focus();
  await page.evaluate(
    ([alpha, ...deleted]) => {
      for (const path of deleted) {
        delete window.scenario.files![path!];
      }
      window.emit("files-changed", { cwd: alpha, folders: ["src"] });
    },
    [alpha, second, file],
  );
  await expect(text).toHaveText("one");
  await expect(shell).toBeFocused();
  await expect(page.locator(".editing .problem")).toHaveCount(0);

  // launch's own script stores the first scenario again at each load: the last file is one it never had.
  await page.addInitScript(
    ([key, path]) => localStorage.setItem(key!, path!),
    [`last-file:${alpha}`, `${alpha}/src/removed.ts`],
  );
  await page.reload();
  await expect(text).toHaveText("three");
  await expect(page.locator(".editing .problem")).toHaveCount(0);
});

test("the open file deleted with its folder, the one left visited over 10 minutes ago: the files tree opens on the nearest folder left", async ({
  page,
}) => {
  const deep = `${alpha}/docs/guides/setup/first.md`;
  await launch(
    page,
    { projects: [alpha], files: { [deep]: "one\n", [`${alpha}/docs/guides/index.md`]: "", [file]: "" } },
    {
      [`last-file:${alpha}`]: deep,
      [`caret-history:${alpha}`]: JSON.stringify({ entries: [visitedAt(file, 11), visitedAt(deep, 0)], index: 1 }),
      [`files-expanded:${alpha}`]: "[]",
    },
  );
  await expect(page.locator(".cm-line").first()).toHaveText("one");
  await page.evaluate(
    ([alpha, deep]) => {
      delete window.scenario.files![deep!];
      window.emit("files-changed", { cwd: alpha, folders: ["docs/guides"] });
    },
    [alpha, deep],
  );
  const tree = searchTree(page);
  await expect(tree.locator('[aria-current="true"]')).toHaveAttribute("data-key", "docs/guides");
  await expect(tree.locator('[data-key="docs/guides/index.md"]')).toBeVisible();
  await expect(page.locator(".editing .problem")).toHaveCount(0);
});

test("a config chip's click opens it in the editor; another closes it", async ({ page }) => {
  const biome = `${alpha}/biome.json`;
  await launch(page, {
    projects: [alpha],
    detected: { kind: "Rust crate", manifests: ["Cargo.toml"], configs: ["biome.json"] },
    files: { [biome]: "{}\n" },
  });
  const chip = page.locator(".config-chip[aria-label='biome.json']");
  await chip.click();
  await expect(page.locator(".editing .cm-content")).toHaveText("{}");
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("tab", { name: "In file", exact: true })).toBeDisabled();
});

const holdDoubleAlt = async (page: Page) => {
  await page.keyboard.press("Alt");
  await page.keyboard.down("Alt");
};

test("caret history: a jump away is an entry, Alt+← returns to it and Alt+→ comes back, with no box", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], files: { [file]: "line\n".repeat(1000) } }, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-content").focus();
  await page.keyboard.press("Control+End");
  await expect.poll(() => caretEntries(page)).toHaveLength(2);
  const lineNumber = (n: number) =>
    page.locator(".cm-lineNumbers .cm-gutterElement", { hasText: new RegExp(`^${n}$`) });
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(lineNumber(1)).toBeInViewport();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(lineNumber(1001)).toBeInViewport();
  await expect(page.getByRole("region", { name: "Caret history" })).toBeHidden();
});

test("caret history follows edits: lines added above a remembered place move it, and Alt+← lands on it", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], files: { [file]: "line\n".repeat(1000) } }, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-content").focus();
  await page.keyboard.press("Control+Home");
  for (let press = 0; press < 4; press++) {
    await page.keyboard.press("ArrowDown");
  }
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+Home");
  await expect.poll(() => caretEntries(page)).toHaveLength(3);
  for (let press = 0; press < 3; press++) {
    await page.keyboard.press("Enter");
  }
  await expect.poll(async () => (await caretEntries(page)).map(({ line }) => line)).toEqual([8, 1004, 4]);
  await page.keyboard.press("Alt+ArrowLeft");
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.locator(".cm-activeLine")).toHaveText("line");
  await expect.poll(async () => (await caretEntries(page))[0]).toMatchObject({ line: 8, column: 1 });
});

test("caret history: an entry past the end of a file that got shorter moves to its end on an edit", async ({
  page,
}) => {
  const past = { path: file, offset: 5000, line: 900, column: 1, text: "", time: 1 };
  await launch(
    page,
    { projects: [alpha], files: { [file]: "line\nline" } },
    {
      [`last-file:${alpha}`]: file,
      [`caret-history:${alpha}`]: JSON.stringify({ entries: [past], index: 0 }),
    },
  );
  await page.locator(".cm-content").focus();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => (await caretEntries(page)).map(({ line, column }) => [line, column]))
    .toEqual([
      [3, 5],
      [2, 1],
    ]);
});

const askEditor = (page: Page, id: number, project: string, tool: string, args: Record<string, unknown> = {}) =>
  page.evaluate((request) => window.emit("mcp-request", request), { id, project, tool, arguments: args });

test("an agent's get_open_file answers the file, caret, selection (from 1), its text and unsaved changes", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], files: { [file]: "one\ntwo words\n" } }, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-content").focus();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("x");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.press("Control+Shift+ArrowLeft");
  await askEditor(page, 1, alpha, "get_open_file");
  const at = (line: number, column: number) => ({ line, column });
  await expect
    .poll(() => calls(page, "answer_mcp"))
    .toEqual([
      {
        id: 1,
        error: null,
        result: {
          path: file,
          caret: at(2, 5),
          selection: { start: at(2, 5), end: at(2, 10) },
          selectedText: "words",
          unsaved: true,
        },
      },
    ]);
});

test("the open file and its selection (from 1) are shared for Claude Code", async ({ page }) => {
  await launch(page, { projects: [alpha], files: { [file]: "one\ntwo words\n" } }, { [`last-file:${alpha}`]: file });
  const shared = async () => (await calls(page, "share_open_file")).at(-1);
  await page.locator(".cm-content").focus();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+End");
  const [start, end] = [
    { line: 2, column: 1 },
    { line: 2, column: 10 },
  ];
  await expect
    .poll(shared)
    .toEqual({ project: alpha, openFile: { path: file, selected_text: "two words", start, end } });
  await page.keyboard.press("ArrowRight");
  await expect.poll(shared).toEqual({ project: alpha, openFile: { path: file, selected_text: "", start: end, end } });
});

test("no open file is shared as none", async ({ page }) => {
  await launch(page, { projects: [alpha] });
  await expect.poll(() => calls(page, "share_open_file")).toEqual([{ project: alpha, openFile: null }]);
});

test("an agent's open_file opens a checkout-relative path at its line and column, caret history taking it; a missing file is its error; another project's call isn't this window's", async ({
  page,
}) => {
  const other = `${alpha}/src/other.ts`;
  await launch(
    page,
    { projects: [alpha], files: { [file]: "main\n", [other]: "one\ntwo\n" } },
    { [`last-file:${alpha}`]: file },
  );
  await askEditor(page, 1, beta, "open_file", { path: "src/other.ts" });
  await askEditor(page, 2, alpha, "open_file", { path: "src/other.ts", line: 2, column: 3 });
  await expect.poll(() => calls(page, "answer_mcp")).toEqual([{ id: 2, result: { path: other }, error: null }]);
  await expect(page.locator(".cm-content")).toHaveText("onetwo");
  await expect.poll(async () => (await caretEntries(page)).at(-1)).toMatchObject({ path: other, line: 2, column: 3 });
  await askEditor(page, 3, alpha, "open_file", { path: `${alpha}/src/gone.ts` });
  await expect
    .poll(async () => (await calls(page, "answer_mcp")).at(-1))
    .toEqual({ id: 3, result: null, error: `${alpha}/src/gone.ts: no such file` });
});

test("an agent's highlight_lines opens the file, its lines marked with the tooltip above them; a click in the editor blinks them, then they go", async ({
  page,
}) => {
  const other = `${alpha}/src/other.ts`;
  await launch(
    page,
    { projects: [alpha], files: { [file]: "main\n", [other]: "one\ntwo\nthree\nfour\n" } },
    { [`last-file:${alpha}`]: file },
  );
  const tooltip = "Where the count starts";
  await askEditor(page, 1, alpha, "highlight_lines", { path: "src/other.ts", start_line: 2, end_line: 3, tooltip });
  await expect.poll(() => calls(page, "answer_mcp")).toEqual([{ id: 1, result: { path: other }, error: null }]);
  const highlighted = page.locator(".cm-agent-highlight");
  const note = page.locator(".editor").getByRole("note");
  await expect(highlighted).toHaveText(["two", "three"]);
  await expect(note).toHaveText(tooltip);
  expect((await note.boundingBox())!.y).toBeLessThan((await highlighted.first().boundingBox())!.y);
  await page.locator(".cm-content").click();
  await expect(page.locator(".cm-agent-leaving")).toHaveCount(3);
  await expect(highlighted).toHaveCount(0);
  await expect(note).toHaveCount(0);
});

test("a highlight on the shown file goes when its timeout passes, after blinking; a new one takes its place", async ({
  page,
}) => {
  await page.clock.install();
  await launch(page, { projects: [alpha], files: { [file]: "one\ntwo\nthree\n" } }, { [`last-file:${alpha}`]: file });
  await expect(page.locator(".cm-content")).toHaveText("onetwothree");
  await page.clock.pauseAt(Date.now() + 60_000);
  const highlighted = page.locator(".cm-agent-highlight");
  await askEditor(page, 1, alpha, "highlight_lines", { path: file, start_line: 1, timeout_seconds: 5 });
  await expect(highlighted).toHaveText(["one"]);
  await askEditor(page, 2, alpha, "highlight_lines", { path: file, start_line: 3, timeout_seconds: 5 });
  await expect(highlighted).toHaveText(["three"]);
  await page.clock.runFor(4_900);
  await expect(page.locator(".cm-agent-leaving")).toHaveCount(0);
  await page.clock.runFor(100);
  await expect(page.locator(".cm-agent-leaving")).toHaveText(["three"]);
  await page.clock.runFor(800);
  await expect(highlighted).toHaveCount(0);
});

test("an agent's tour shows its stops in turn, with a bar to pause, step and end it; a click in the editor pauses it (the focus an opened file's editor takes doesn't), Esc and stop_tour end it", async ({
  page,
}) => {
  const other = `${alpha}/src/other.ts`;
  await page.clock.install();
  await launch(
    page,
    { projects: [alpha], files: { [file]: "main\n", [other]: "one\ntwo\nthree\n" } },
    { [`last-file:${alpha}`]: file },
  );
  await expect(page.locator(".cm-content")).toHaveText("main");
  await page.clock.pauseAt(Date.now() + 60_000);
  // Preact runs effects after a frame, which the paused clock holds.
  const frames = () => page.clock.runFor(100);
  const stops = [
    { path: file, tooltip: "Where it starts" },
    { path: "src/other.ts", start_line: 2, end_line: 3 },
    { path: other, start_line: 1 },
  ];
  await askEditor(page, 1, alpha, "start_tour", { stops, seconds: 10 });
  await expect
    .poll(() => calls(page, "answer_mcp"))
    .toEqual([{ id: 1, result: { paths: [file, other, other] }, error: null }]);
  const tour = page.getByRole("toolbar", { name: "Tour" });
  const highlighted = page.locator(".cm-agent-highlight");
  await expect(tour).toContainText("1 / 3");
  await frames();
  await expect(highlighted).toHaveText(["main"]);
  await expect(page.locator(".editor").getByRole("note")).toHaveText("Where it starts");
  await expect(tour.getByRole("button", { name: "Previous stop" })).toBeDisabled();
  await page.clock.runFor(10_000);
  await expect(tour).toContainText("2 / 3");
  await frames();
  await expect(highlighted).toHaveText(["two", "three"]);
  await page.locator(".cm-content").click();
  await expect(tour.getByRole("button", { name: "Play" })).toBeVisible();
  await page.clock.runFor(800);
  await expect(highlighted).toHaveCount(0);
  await page.clock.runFor(20_000);
  await expect(tour).toContainText("2 / 3");
  await tour.getByRole("button", { name: "Previous stop" }).click();
  await expect(tour).toContainText("1 / 3");
  await frames();
  await expect(highlighted).toHaveText(["main"]);
  await page.clock.runFor(20_000);
  await expect(tour).toContainText("1 / 3");
  await tour.getByRole("button", { name: "Play" }).click();
  await frames();
  await page.clock.runFor(10_000);
  await expect(tour).toContainText("2 / 3");
  await frames();
  await page.clock.runFor(10_000);
  await expect(tour).toContainText("3 / 3");
  await frames();
  await expect(highlighted).toHaveText(["one"]);
  await expect(tour.getByRole("button", { name: "Next stop" })).toBeDisabled();
  await page.clock.runFor(10_000);
  await expect(tour).toHaveCount(0);
  await expect(page.locator(".cm-agent-leaving")).toHaveText(["one"]);
  await page.clock.runFor(800);
  await expect(highlighted).toHaveCount(0);
  await askEditor(page, 2, alpha, "start_tour", { stops, seconds: 10 });
  await expect(tour).toContainText("1 / 3");
  await frames();
  await page.keyboard.press("Escape");
  await expect(tour).toHaveCount(0);
  await askEditor(page, 3, alpha, "start_tour", { stops, seconds: 10 });
  await expect(tour).toContainText("1 / 3");
  await askEditor(page, 4, alpha, "stop_tour", {});
  await expect(tour).toHaveCount(0);
  await askEditor(page, 5, alpha, "start_tour", { stops: [{ path: file, elements: ["A"] }], seconds: 10 });
  await expect
    .poll(async () => (await calls(page, "answer_mcp")).at(-1))
    .toEqual({ id: 5, result: null, error: `${file}: not a mermaid file (.mmd, .mermaid)` });
  await expect(tour).toHaveCount(0);
});

const diagramFile = `${alpha}/docs/flow.mmd`;

test("a mermaid file's Preview (an agent's open_file can set it) shows its diagram in the editor's place, drawn again with the file's edits; one mermaid can't draw shows its error", async ({
  page,
}) => {
  await launch(
    page,
    { projects: [alpha], files: { [diagramFile]: "flowchart LR\n  A[Start] --> B[End]\n" } },
    { [`last-file:${alpha}`]: diagramFile },
  );
  const preview = page.getByRole("button", { name: "Preview" });
  const diagram = page.getByLabel("Diagram");
  await expect(preview).toHaveAttribute("aria-pressed", "false");
  await askEditor(page, 1, alpha, "open_file", { path: "docs/flow.mmd", preview: true });
  await expect(preview).toHaveAttribute("aria-pressed", "true");
  const labels = diagram.locator(".nodeLabel");
  await expect(labels).toHaveText(["Start", "End"]);
  await expect(page.locator(".editing .cm-editor")).toBeHidden();
  await preview.click();
  await page.locator(".cm-content").focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("  B --> C[Again]");
  await preview.click();
  await expect(labels).toHaveText(["Start", "End", "Again"]);
  await preview.click();
  await page.locator(".cm-content").focus();
  await page.keyboard.type(" -->");
  await preview.click();
  await expect(diagram.locator(".problem")).toBeVisible();
});

test("an agent's highlight_diagram opens the file's preview, its elements outlined with the tooltip above; a click in the diagram blinks them, then they go; a file not mermaid's is its error", async ({
  page,
}) => {
  await launch(
    page,
    { projects: [alpha], files: { [file]: "main\n", [diagramFile]: "flowchart TD\n  A[Start] --> B[End]\n" } },
    { [`last-file:${alpha}`]: file },
  );
  const tooltip = "Where it ends";
  await askEditor(page, 1, alpha, "highlight_diagram", { path: "docs/flow.mmd", elements: ["B", "L_A_B_0"], tooltip });
  await expect.poll(() => calls(page, "answer_mcp")).toEqual([{ id: 1, result: { path: diagramFile }, error: null }]);
  const diagram = page.getByLabel("Diagram");
  const highlighted = diagram.locator(".diagram-highlight");
  await expect(highlighted).toHaveCount(2);
  await expect(highlighted.first()).toHaveAttribute("data-id", "L_A_B_0");
  await expect(highlighted.last()).toContainText("End");
  const note = diagram.getByRole("note");
  await expect(note).toHaveText(tooltip);
  expect((await note.boundingBox())!.y).toBeLessThan((await highlighted.last().boundingBox())!.y);
  await diagram.click();
  await expect(diagram).toHaveClass(/diagram-leaving/);
  await expect(highlighted).toHaveCount(0);
  await expect(note).toHaveCount(0);
  await askEditor(page, 2, alpha, "highlight_diagram", { path: file, elements: ["A"] });
  await expect
    .poll(async () => (await calls(page, "answer_mcp")).at(-1))
    .toEqual({ id: 2, result: null, error: `${file}: not a mermaid file (.mmd, .mermaid)` });
});

const pythonFile = `${alpha}/src/main.py`;

test("a Python file starts its language server: its diagnostic underlined, its state in the status line, a click shows its stderr and restarts it", async ({
  page,
}) => {
  await launch(
    page,
    { projects: [alpha], files: { [pythonFile]: "main = 1\n" }, languageServer: { stderr: ["ty starting"] } },
    { [`last-file:${alpha}`]: pythonFile },
  );
  await expect(page.locator(".cm-lintRange-error")).toHaveText("main");
  await expect(page.locator(".cm-lintRange-error")).toHaveCSS("text-decoration-style", "wavy");
  const state = page.locator(".panes:not([inert]) .status-line .language-server");
  await expect(state).toHaveText("python server: ready");
  expect(await calls(page, "start_language_server")).toMatchObject([
    { cwd: alpha, checkout: alpha, language: "python" },
  ]);
  await state.click();
  const output = page.getByRole("dialog", { name: "Language server" });
  await expect(output.locator("pre")).toHaveText("ty starting");
  await output.getByRole("button", { name: "Restart" }).click();
  await expect.poll(() => calls(page, "stop_language_server")).toEqual([{ id: 1 }]);
  await expect.poll(async () => (await calls(page, "start_language_server")).length).toBe(2);
  await expect(state).toHaveText("python server: ready");
});

test("a language server's hint is two lines inside the window, the rest of it scrolls", async ({ page }) => {
  const hover = `\`\`\`python\nbuiltins\n\`\`\`\n\`\`\`python\ndef main()\n\`\`\`\n---\n${"Creates a `str` using interpolation. ".repeat(40)}\n# Examples\nmore`;
  await launch(
    page,
    { projects: [alpha], files: { [pythonFile]: "main = 1\n" }, languageServer: { hover } },
    { [`last-file:${alpha}`]: pythonFile },
  );
  await page.locator(".cm-lintRange-error").hover();
  const hint = page.locator(".cm-lsp-hover-tooltip");
  await expect(hint).toContainText("def main()");
  await expect(hint.locator("p code").first()).toHaveCSS("display", "inline");
  const { x, width, height } = (await hint.boundingBox())!;
  expect(height).toBe(40);
  expect(x).toBeGreaterThanOrEqual(0);
  expect(x + width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(await hint.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  expect(await hint.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("a language server's information message shows in the status line under its name, then leaves; its output keeps it", async ({
  page,
}) => {
  const goFile = `${alpha}/main.go`;
  await launch(
    page,
    {
      projects: [alpha],
      files: { [goFile]: "package main\n" },
      languageServer: { messages: [{ type: 3, message: "Finished loading packages." }] },
    },
    { [`last-file:${alpha}`]: goFile },
  );
  const state = page.locator(".panes:not([inert]) .status-line .language-server");
  await expect(state).toHaveText("go server: Finished loading packages.");
  await expect(page.locator(".cm-dialog")).toHaveCount(0);
  await expect(state).toHaveText("go server: ready", { timeout: 10_000 });
  await state.click();
  await expect(page.getByRole("dialog", { name: "Language server" })).toContainText("Finished loading packages.");
});

test("a language server's error message stays in the status line until its output is opened", async ({ page }) => {
  await page.clock.install();
  await launch(
    page,
    {
      projects: [alpha],
      files: { [pythonFile]: "main = 1\n" },
      languageServer: {
        messages: [
          { type: 1, message: "No interpreter found" },
          { type: 3, message: "Indexed" },
        ],
      },
    },
    { [`last-file:${alpha}`]: pythonFile },
  );
  const state = page.locator(".panes:not([inert]) .status-line .language-server");
  await expect(state).toHaveText("python server: No interpreter found");
  await page.clock.runFor(60_000);
  await expect(state).toHaveText("python server: No interpreter found");
  await state.click();
  await expect(page.getByRole("dialog", { name: "Language server" })).toContainText("No interpreter found");
  await expect(state).toHaveText("python server: ready");
});

test("a language server that is off for the project does not start, the status line says so", async ({ page }) => {
  const settings = { disabled: true, command: [], environment: {}, options: null };
  await launch(
    page,
    {
      projects: [alpha],
      files: { [pythonFile]: "main = 1\n" },
      languageServerSettings: { [`${alpha}:python`]: settings },
    },
    { [`last-file:${alpha}`]: pythonFile },
  );
  await expect(page.locator(".panes:not([inert]) .status-line .language-server")).toHaveText("python server: off");
  expect(await calls(page, "start_language_server")).toEqual([]);
});

test("the project's language server settings reach the server unchanged as initializationOptions", async ({ page }) => {
  const goFile = `${alpha}/main.go`;
  const options = { directoryFilters: ["-**/vendor"], diagnosticsDelay: "2s" };
  await launch(
    page,
    {
      projects: [alpha],
      files: { [goFile]: "package main\n" },
      languageServerSettings: { [`${alpha}:go`]: { disabled: false, command: [], environment: {}, options } },
    },
    { [`last-file:${alpha}`]: goFile },
  );
  await expect(page.locator(".panes:not([inert]) .status-line .language-server")).toHaveText("go server: ready");
  const sent = (await calls(page, "write_language_server")).map(({ message }) => JSON.parse(message as string));
  expect(sent.find((message) => message.method === "initialize").params.initializationOptions).toEqual(options);
});

test("an exited language server shows Restart in the status line, and the next file in its language starts it again", async ({
  page,
}) => {
  const other = `${alpha}/src/other.py`;
  await launch(
    page,
    {
      projects: [alpha],
      files: { [pythonFile]: "main = 1\n", [other]: "other = 2\n" },
      languageServer: { exitsFirst: true },
    },
    { [`last-file:${alpha}`]: pythonFile },
  );
  const state = page.locator(".panes:not([inert]) .status-line .language-server");
  await expect(state).toHaveText("python server: exited 2");
  const restart = page.locator(".panes:not([inert]) .status-line").getByRole("button", { name: "Restart" });
  await expect(restart).toBeVisible();
  await askEditor(page, 1, alpha, "open_file", { path: "src/other.py" });
  await expect(state).toHaveText("python server: ready");
  await expect(restart).toBeHidden();
  expect(await calls(page, "start_language_server")).toHaveLength(2);
});

test("Restart in the status line starts an exited language server", async ({ page }) => {
  await launch(
    page,
    { projects: [alpha], files: { [pythonFile]: "main = 1\n" }, languageServer: { exitsFirst: true } },
    { [`last-file:${alpha}`]: pythonFile },
  );
  await page.getByRole("button", { name: "Restart" }).click();
  await expect(page.locator(".panes:not([inert]) .language-server")).toHaveText("python server: ready");
});

test("F12 goes to the server's definition in another file, caret history taking the jump; F1 lists the server's keys", async ({
  page,
}) => {
  const other = `${alpha}/src/other.py`;
  await launch(
    page,
    {
      projects: [alpha],
      files: { [pythonFile]: "import other\n", [other]: "one\ndef two(): pass\n" },
      languageServer: { definition: { path: other, line: 1, character: 4 } },
    },
    { [`last-file:${alpha}`]: pythonFile },
  );
  await expect(page.locator(".panes:not([inert]) .language-server")).toHaveText("python server: ready");
  await page.locator(".cm-content").focus();
  await page.keyboard.press("F12");
  await expect(page.locator(".cm-content")).toHaveText("onedef two(): pass");
  await expect.poll(async () => (await caretEntries(page)).at(-1)).toMatchObject({ path: other, line: 2, column: 5 });
  await page.keyboard.press("F1");
  await expect(page.getByRole("dialog", { name: "Keys" })).toContainText(
    "Go to definitionF12Find usagesShift F12Format the fileAlt Shift F",
  );
});

test("double Alt held opens the caret history box: ← / → step, releasing Alt closes it there, Esc goes back to the start", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], files: { [file]: "line\n".repeat(1000) } }, { [`last-file:${alpha}`]: file });
  const caretBox = page.getByRole("region", { name: "Caret history" });
  const entries = caretBox.locator(".section-row");
  await page.locator(".cm-content").focus();
  await page.keyboard.press("Control+End");
  await expect.poll(() => caretEntries(page)).toHaveLength(2);
  const lineNumber = (n: number) =>
    page.locator(".cm-lineNumbers .cm-gutterElement", { hasText: new RegExp(`^${n}$`) });
  await holdDoubleAlt(page);
  await expect(entries).toHaveCount(2);
  await expect(entries.first()).toContainText("main.ts:1001:1");
  await expect(entries.first()).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(lineNumber(1)).toBeInViewport();
  await expect(entries.nth(1)).toHaveAttribute("aria-current", "true");
  await page.keyboard.up("Alt");
  await expect(caretBox).toBeHidden();
  await expect(lineNumber(1)).toBeInViewport();
  await holdDoubleAlt(page);
  await page.keyboard.press("ArrowRight");
  await expect(lineNumber(1001)).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(lineNumber(1)).toBeInViewport();
  await expect(caretBox).toBeHidden();
  await page.keyboard.up("Alt");
});

test("double Alt released without a step closes the caret history box; an entry clicked while Alt is held goes there", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], files: { [file]: "line\n".repeat(1000) } }, { [`last-file:${alpha}`]: file });
  const caretBox = page.getByRole("region", { name: "Caret history" });
  await page.locator(".cm-content").focus();
  await page.keyboard.press("Control+End");
  await expect.poll(() => caretEntries(page)).toHaveLength(2);
  await page.keyboard.press("Alt");
  await page.keyboard.press("Alt");
  await expect(caretBox).toBeHidden();
  await holdDoubleAlt(page);
  await caretBox.locator(".section-row").nth(1).click();
  await expect(caretBox).toBeHidden();
  await expect(page.locator(".cm-lineNumbers .cm-gutterElement", { hasText: /^1$/ })).toBeInViewport();
  await page.keyboard.up("Alt");
});

test("caret history strikes out a deleted file's entries, and Alt+← / Alt+→ step over them", async ({ page }) => {
  const [first, deleted] = [`${alpha}/src/first.ts`, `${alpha}/src/deleted.ts`];
  const at = (path: string, line: number) => ({ path, offset: 0, line, column: 1, text: "", time: Date.now() });
  await launch(
    page,
    { projects: [alpha], files: { [first]: "one\n", [deleted]: "two\n", [file]: "three\n" } },
    {
      [`last-file:${alpha}`]: file,
      [`caret-history:${alpha}`]: JSON.stringify({ entries: [at(first, 1), at(deleted, 1), at(file, 1)], index: 2 }),
    },
  );
  const entries = page.getByRole("region", { name: "Caret history" }).locator(".section-row");
  await page.evaluate(
    ([alpha, deleted]) => {
      delete window.scenario.files![deleted];
      window.emit("git-changed", alpha);
    },
    [alpha, deleted] as const,
  );
  await page.locator(".cm-content").focus();
  await holdDoubleAlt(page);
  await expect(entries.nth(1)).toBeDisabled();
  await expect(entries.nth(1)).toHaveCSS("text-decoration-line", "line-through");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".cm-line").first()).toHaveText("one");
  await expect(entries.nth(2)).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".cm-line").first()).toHaveText("three");
  await page.keyboard.up("Alt");
});

test("the editor losing focus saves its edits", async ({ page }) => {
  await launch(page, { projects: [alpha], files: { [file]: "one\n" } }, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("two");
  expect(await calls(page, "write_file")).toHaveLength(0);
  await page.locator(".editing .pane-header").click();
  await expect
    .poll(() => calls(page, "write_file"))
    .toEqual([{ root: alpha, path: file, text: "one\ntwo", expected: "one\n" }]);
});

test("closing the window from the editor (Alt+F4) saves its edits before the window goes", async ({ page }) => {
  await launch(page, { projects: [alpha], files: { [file]: "one\n" } }, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("two");
  await page.evaluate(() => window.emit("tauri://close-requested"));
  await expect.poll(() => calls(page, "plugin:window|destroy")).toHaveLength(1);
  const commands = (await page.evaluate(() => window.calls)).map((call) => call.cmd);
  expect(commands.indexOf("write_file")).toBeLessThan(commands.indexOf("plugin:window|destroy"));
  expect(await page.evaluate(() => window.scenario.files)).toEqual({ [file]: "one\ntwo" });
});

test("closing a project saves its editor before Rust stops taking the project's files", async ({ page }) => {
  await launch(page, { projects: [alpha, beta], files: { [file]: "one\n" } }, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("two");
  await page.keyboard.press("Control+F4");
  await expect.poll(() => calls(page, "close_project")).toEqual([{ path: alpha }]);
  const commands = (await page.evaluate(() => window.calls)).map((call) => call.cmd);
  expect(commands.indexOf("write_file")).toBeLessThan(commands.indexOf("close_project"));
  expect(await page.evaluate(() => window.scenario.files)).toEqual({ [file]: "one\ntwo" });
});

test("a change on disk loads into an unedited editor, and is never saved over unless Ctrl+S says so", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], files: { [file]: "one\n" } }, { [`last-file:${alpha}`]: file });
  const onDisk = (text?: string) =>
    page.evaluate(
      ([path, text]) => {
        if (text !== undefined) {
          window.scenario.files![path] = text;
        }
        return window.scenario.files![path];
      },
      [file, text] as const,
    );
  await expect(page.locator(".cm-line")).toHaveText(["one", ""]);
  await onDisk("zero\none\n");
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await expect(page.locator(".cm-line")).toHaveText(["zero", "one", ""]);
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("two");
  await onDisk("other\n");
  await page.locator(".editing .pane-header").click();
  await expect(page.locator(".editing .pane-header .problem")).toContainText("changed on disk");
  expect(await onDisk()).toBe("other\n");
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+s");
  await expect.poll(() => onDisk()).toBe("zero\none\ntwo");
  await expect(page.locator(".editing .pane-header .problem")).toHaveCount(0);
});

test("a change on disk that drops one of two blank lines at the end loads", async ({ page }) => {
  await launch(page, { projects: [alpha], files: { [file]: "one\n\n" } }, { [`last-file:${alpha}`]: file });
  await expect(page.locator(".cm-line")).toHaveText(["one", "", ""]);
  await page.evaluate((file) => {
    window.scenario.files![file] = "one\n";
    dispatchEvent(new Event("focus"));
  }, file);
  await expect(page.locator(".cm-line")).toHaveText(["one", ""]);
});

test("a change on disk while an earlier one loads is loaded too", async ({ page }) => {
  await launch(page, { projects: [alpha], files: { [file]: "one\n" } }, { [`last-file:${alpha}`]: file });
  await expect(page.locator(".cm-line")).toHaveText(["one", ""]);
  await page.evaluate((file) => {
    for (const text of ["half\n", "half\nfull\n"]) {
      window.scenario.files![file] = text;
      dispatchEvent(new Event("focus"));
    }
  }, file);
  await expect(page.locator(".cm-line")).toHaveText(["half", "full", ""]);
});

test("a refused save's edits undone load what's on disk and clear the problem", async ({ page }) => {
  await launch(page, { projects: [alpha], files: { [file]: "one\n" } }, { [`last-file:${alpha}`]: file });
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("two");
  await page.evaluate((file) => (window.scenario.files![file] = "other\n"), file);
  await page.locator(".editing .pane-header").click();
  await expect(page.locator(".editing .pane-header .problem")).toContainText("changed on disk");
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+z");
  await expect(page.locator(".cm-line")).toHaveText(["other", ""]);
  await expect(page.locator(".editing .pane-header .problem")).toHaveCount(0);
});

// main.ts and README.md, each found by its own Files query; `openFile` types it and opens the file row (the one with a dot).
const twoFiles = (page: Page) => ({
  launchTwoFiles: () =>
    launch(
      page,
      {
        projects: [alpha],
        files: { [file]: "one\n", [`${alpha}/README.md`]: "# alpha\n" },
        stdout: { "call_fd_fzf README": ["README.md"], "call_fd_fzf main": ["src/main.ts"] },
      },
      { [`last-file:${alpha}`]: file },
    ),
  openFile: async (query: string) => {
    await page.keyboard.press("Control+Alt+KeyF");
    await searchBar(page).fill(query);
    await searchRows(page).filter({ hasText: /\./ }).click();
    await page.keyboard.press("Enter");
  },
});

test("a refused save's edits survive opening another file: back, still refused; Ctrl+S writes them, undo loads the disk's", async ({
  page,
}) => {
  const { launchTwoFiles, openFile } = twoFiles(page);
  await launchTwoFiles();
  const problem = page.locator(".pane-header .problem");
  const onDisk = () => page.evaluate((file) => window.scenario.files![file], file);
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("two");
  // The disk's line ending changes too: the kept text still splits by its own.
  await page.evaluate((file) => (window.scenario.files![file] = "other\r\n"), file);
  await page.locator(".editing .pane-header").click();
  await expect(problem).toContainText("changed on disk");
  await openFile("README");
  await expect(page.locator(".cm-content")).toHaveText("# alpha");
  await openFile("main");
  await expect(page.locator(".cm-line")).toHaveText(["one", "two"]);
  await expect(problem).toContainText("changed on disk");
  expect(await onDisk()).toBe("other\r\n");
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+s");
  await expect.poll(onDisk).toBe("one\ntwo");
  await expect(problem).toHaveCount(0);
  await openFile("README");
  await openFile("main");
  await expect(page.locator(".cm-line")).toHaveText(["one", "two"]);
  await expect(problem).toHaveCount(0);
});

test("a refused save's edits kept after opening another file, undone, load what's on disk", async ({ page }) => {
  const { launchTwoFiles, openFile } = twoFiles(page);
  await launchTwoFiles();
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("two");
  await page.evaluate((file) => (window.scenario.files![file] = "other\n"), file);
  await openFile("README");
  await expect(page.locator(".cm-content")).toHaveText("# alpha");
  await openFile("main");
  await expect(page.locator(".cm-line")).toHaveText(["one", "two"]);
  await expect(page.locator(".pane-header .problem")).toContainText("changed on disk");
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+z");
  await expect(page.locator(".cm-line")).toHaveText(["other", ""]);
  await expect(page.locator(".pane-header .problem")).toHaveCount(0);
});

test("a save while the last one is on its way isn't refused", async ({ page }) => {
  await launch(
    page,
    { projects: [alpha], files: { [file]: "one\n" }, slowWrites: true },
    { [`last-file:${alpha}`]: file },
  );
  for (const text of ["two", "three"]) {
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(text);
    await page.locator(".editing .pane-header").click();
  }
  await expect.poll(() => page.evaluate((file) => window.scenario.files![file], file)).toBe("one\ntwothree");
  await expect(page.locator(".editing .pane-header .problem")).toHaveCount(0);
});

test("Files: fd | fzf's matches as a tree in fzf's order, the first selected; empty shows the whole tree", async ({
  page,
}) => {
  await launch(page, {
    projects: [alpha],
    files: { [file]: "one\n" },
    // An older fd's `./` too.
    stdout: { "call_fd_fzf main": ["main.rs", "./src/main.ts"] },
  });
  const rows = searchRows(page);
  await expect(rows).toHaveText(["▸src"]);
  await expect(page.getByRole("button", { name: "Whole word" })).toBeDisabled();
  await page.keyboard.type("main");
  await expect(commandLine(page)).toHaveValue("call_fd_fzf main");
  await expect(rows).toHaveText(["main.rs", "▾src", "main.ts"]);
  await expect(rows.first()).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(preview(page)).toHaveText("one");
  await page.keyboard.press("Enter");
  await expect(page.locator(".cm-content")).toHaveText("one");
  await page.keyboard.press("Control+Alt+KeyF");
  await searchBar(page).fill("");
  await expect(rows).toHaveText(["▾src", "main.ts"]);
});

test("a search cut at its 200th result says so; fewer don't", async ({ page }) => {
  const paths = (count: number) => Array.from({ length: count }, (_, index) => `file-${index}.ts`);
  await launch(page, {
    projects: [alpha],
    stdout: { "call_fd_fzf many": paths(250), "call_fd_fzf few": paths(3) },
  });
  const note = page.locator(".search-tree .section-note");
  await page.keyboard.type("many");
  await expect(note).toHaveText("The first 200 only: narrow the search for the rest.");
  await searchBar(page).fill("few");
  await expect(searchRows(page)).toHaveCount(3);
  await expect(note).toBeHidden();
});

test("Files shows what to install for a program not on PATH, and runs nothing", async ({ page }) => {
  await launch(page, { projects: [alpha], notOnPath: ["fzf"] });
  await page.keyboard.type("main");
  await expect(page.locator(".search-pane .install")).toContainText("winget install junegunn.fzf");
  await expect(page.locator(".search-pane .install")).not.toContainText("sharkdp.fd");
  expect(await calls(page, "call_fd_fzf")).toEqual([]);
});

test("double Shift then Tab searches in files with rg; a match previews at its line, Enter opens it at its line and column", async ({
  page,
}) => {
  const match = {
    type: "match",
    data: {
      path: { text: "src/main.ts" },
      lines: { text: "  é needle\n" },
      line_number: 300,
      submatches: [{ match: { text: "needle" }, start: 5, end: 11 }],
    },
  };
  await launch(
    page,
    {
      projects: [alpha],
      files: { [file]: `one\n${"two\n".repeat(298)}  é needle\n` },
      stdout: { "call_rg needle": [JSON.stringify({ type: "begin" }), JSON.stringify(match)] },
    },
    { [`last-file:${alpha}`]: file },
  );
  await page.setViewportSize({ width: 1600, height: 720 });
  await page.locator(".cm-content").press("Shift+KeyA");
  await page.keyboard.press("Shift");
  await expect(searchTree(page)).toBeHidden();
  await page.keyboard.press("Shift");
  await page.keyboard.press("Shift");
  await expect(searchBar(page)).toBeFocused();
  await expect(page.getByRole("tab", { name: "Files", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("tab", { name: "In files" })).toHaveAttribute("aria-selected", "true");
  const rows = searchRows(page);
  await expect(rows).toHaveText(["▾src", "main.ts"]);
  await page.keyboard.type("needle");
  await expect(commandLine(page)).toHaveValue("call_rg needle");
  await expect(rows).toHaveText(["▾src", "main.ts", "300 é needle"]);
  await expect(rows.locator("mark")).toHaveText("needle");
  await expect(rows.nth(2)).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("region", { name: "Preview" }).locator(".cm-selectionBackground")).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Preview" }).locator(".cm-search-match")).toHaveText("needle");
  await expect(page.locator(".cm-scroll-match")).toHaveCount(0);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(searchTree(page)).toBeHidden();
  await expect(page.locator(".cm-scroll-match")).toHaveCount(1);
  await expect.poll(async () => (await caretEntries(page)).at(-1)).toMatchObject({ line: 300, column: 5 });
  await expect(page.locator(".cm-search-match")).toHaveText("needle");
  await expect(page.locator(".cm-line", { hasText: "é needle" })).toBeInViewport();
});

test("Shift+Tab from Files skips In file with no file open, to Structure; a match opens the file at its start", async ({
  page,
}) => {
  const match = {
    text: "foo(é,\n  1)",
    range: { start: { line: 1, column: 15 }, end: { line: 2, column: 4 } },
    file: "src\\main.ts",
    lines: 'const é = "é"; foo(é,\n  1);',
  };
  await launch(page, {
    projects: [alpha],
    files: { [file]: 'one\nconst é = "é"; foo(é,\n  1);\n' },
    stdout: { "call_ast_grep foo($$$)": [JSON.stringify(match)] },
  });
  await page.setViewportSize({ width: 1600, height: 720 });
  await page.keyboard.type("foo($$$)");
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("tab", { name: "Structure" })).toHaveAttribute("aria-selected", "true");
  await expect(commandLine(page)).toHaveValue("call_ast_grep 'foo($$$)'");
  const rows = searchRows(page);
  await expect(rows).toHaveText(["▾src", "main.ts", '2const é = "é"; foo(é,']);
  await expect(rows.locator("mark")).toHaveText("foo(é,");
  await expect(preview(page)).toContainText("foo");
  await page.keyboard.press("Enter");
  await expect(searchTree(page)).toBeHidden();
  await expect.poll(async () => (await caretEntries(page)).at(-1)).toMatchObject({ line: 2, column: 16 });
});

test("In files shows what to install for a program not on PATH, and runs nothing; Esc with no file clears the query", async ({
  page,
}) => {
  await launch(page, { projects: [alpha], notOnPath: ["rg"] });
  await page.keyboard.press("Control+Shift+KeyF");
  await page.keyboard.type("main");
  await expect(page.locator(".search-pane .install")).toContainText("winget install BurntSushi.ripgrep.MSVC");
  expect(await calls(page, "call_rg")).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(searchBar(page)).toHaveValue("");
});
