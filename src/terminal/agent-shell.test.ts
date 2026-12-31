import assert from "node:assert/strict";
import { test } from "node:test";
import { quoteCode } from "./agent-shell.ts";

test("quoted code names its lines, and its revision when it has one", () => {
  assert.equal(quoteCode({ path: "/a.ts", first: 3, last: 3, code: "x" }), "/a.ts:3\n```\nx\n```\n");
  assert.match(
    quoteCode({ path: "/a.ts", first: 3, last: 5, code: "x", revision: "1a2b3c4d5e" }),
    /^\/a\.ts:3-5 at 1a2b3c4\n/,
  );
});

test("the fence is longer than any in the code", () => {
  assert.match(
    quoteCode({ path: "/a.md", first: 1, last: 3, code: "````\nx\n````" }),
    /\n`{5}\n````\nx\n````\n`{5}\n$/,
  );
});
