/* A tab of `ide server run` (playwright.server.config.ts): the real Rust, with shells in its own herdr-core. */
import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ponytail: the temporary projects, and their shells in the test's herdr-core, outlive the run.
const openProject = async (page: Page) => {
  const project = mkdtempSync(join(tmpdir(), "ide-project-"));
  await page.goto("/?token=test");
  await page.goto(`/project?project=${encodeURIComponent(project)}`);
  return project;
};

test("a project's shell runs what's typed", async ({ page }) => {
  await openProject(page);
  await page.getByRole("button", { name: "Click to open Terminal" }).click();
  const terminal = page.locator(".panes:not([inert]) .layer:not([hidden])");
  await terminal.locator(".xterm-helper-textarea").pressSequentially(`node -e "console.log('shell-' + 6 * 7)"\n`);
  await expect(terminal.locator(".xterm-rows")).toContainText("shell-42");
});

test("git starts a repository, and lists its new file", async ({ page }) => {
  writeFileSync(join(await openProject(page), "notes.txt"), "a line\n");
  await page.getByRole("button", { name: "Initialize one…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Yes" }).click();
  await expect(page.getByRole("region", { name: "Utility pane" })).toContainText("notes.txt");
});
