import assert from "node:assert/strict";
import { test } from "node:test";
import { pathOf, uriOf } from "./file-uri.ts";

test("a Windows path's URI upper-cases the drive and escapes the rest", () => {
  assert.equal(uriOf("c:\\a b\\ש#.py"), "file:///C:/a%20b/%D7%A9%23.py");
});

test("a URI's path, slashed as the app's, decodes escapes, an escaped drive colon and a lower-case drive included", () => {
  assert.equal(pathOf("file:///c%3A/a%20b/%D7%A9%23.py"), "C:/a b/ש#.py");
});

test("both directions agree on a path whatever its separators", () => {
  assert.equal(uriOf(pathOf(uriOf("C:/project/src/main.py"))), uriOf("C:\\project\\src\\main.py"));
});

test("a Unix path keeps its slashes", () => {
  assert.equal(uriOf("/home/me/a.py"), "file:///home/me/a.py");
  assert.equal(pathOf("file:///home/me/a.py"), "/home/me/a.py");
});
