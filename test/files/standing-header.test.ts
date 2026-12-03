// A definition's `standing:` and `speaks:` (release 1.2.2's design, section 6): `standing: true` makes
// its agents standing sessions, `false` or nothing leaves them one-off; `speaks:` lists whom they may
// speak to, as written, and absent leaves them free to speak to every session and every window they
// are members of. A value of the wrong shape is a problem of the file at its line, and is left out;
// the rest of the definition stands. The Files page shows both. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import type { FileText } from "rp-harness/contract";
import { parseDefinition } from "rp-harness/helpers";
import { loadGuidance } from "../../src/files/index";
import type { AgentDefinition, Problem } from "../../src/files/api";
import { type Bench, bench, scope } from "./support";

let b: Bench | undefined;
afterEach(async () => {
  await b?.close();
  b = undefined;
});

/** A keeper's definition with the header lines `rest`, from line 6 of its file. */
function keeper(rest: string): string {
  return `---\nname: keeper\ndescription: Keeps the lamp.\ntools: []\nreads: []\n${rest}\n---\nYou keep the lamp.\n`;
}

function read(text: string): { definition?: AgentDefinition; problems: Problem[] } {
  const lines = text.split("\n").length - 1;
  const file: FileText = { status: "read", path: "agents/keeper.md", level: "global", kind: "yours", text, start: 1, end: lines, lines, bytes: Buffer.byteLength(text), hash: "0".repeat(64), modified: 0 };
  return parseDefinition(file, "keeper", [], new Set(["keeper"]));
}

test("`standing: true` stands; `false` and no line leave its agents one-off", () => {
  const standing = read(keeper("standing: true"));
  expect(standing.problems).toEqual([]);
  expect(standing.definition?.standing).toBe(true);
  for (const rest of ["standing: false", "given: []"]) {
    const found = read(keeper(rest));
    expect(found.problems).toEqual([]);
    expect(found.definition).toBeDefined();
    expect(found.definition).not.toHaveProperty("standing");
  }
});

test("a `standing:` that is not true or false is a problem at its line, and its agents stay one-off", () => {
  const found = read(keeper("standing: always"));
  expect(found.definition).not.toHaveProperty("standing");
  expect(found.problems).toEqual([expect.objectContaining({ path: "agents/keeper.md", line: 6, message: expect.stringContaining("`standing:` is true or false") })]);
});

test("`speaks:` keeps each pattern as written, bracketed or one a line; none written leaves it absent", () => {
  const bracketed = read(keeper('speaks: ["@character:*", "@gm", campfire]'));
  expect(bracketed.problems).toEqual([]);
  expect(bracketed.definition?.speaks).toEqual(["@character:*", "@gm", "campfire"]);
  const lined = read(keeper('speaks:\n  - "@gm"\n  - campfire'));
  expect(lined.definition?.speaks).toEqual(["@gm", "campfire"]);
  // An empty list speaks to nobody, which is not the same as no line.
  expect(read(keeper("speaks: []")).definition?.speaks).toEqual([]);
  expect(read(keeper("given: []")).definition).not.toHaveProperty("speaks");
});

test("a `speaks:` that is not a list of names is a problem at its line, and is left out rather than taken as nobody", () => {
  const found = read(keeper("speaks: { gm: yes }"));
  expect(found.definition).toBeDefined();
  expect(found.definition).not.toHaveProperty("speaks");
  expect(found.problems).toEqual([expect.objectContaining({ line: 6, message: expect.stringContaining("`speaks:` is a list") })]);
});

test("the Files page shows `standing:` and `speaks:` where a header has them, and neither where it has none", async () => {
  b = await bench({ chat: { "agents/keeper.md": keeper('standing: true\nspeaks: ["@gm"]'), "agents/plain.md": "---\nname: plain\ndescription: Plain.\ntools: []\nreads: []\n---\nYou wait.\n" } });
  const views = await loadGuidance(b.host.files, scope).definitions();
  expect(views.find((view) => view.name === "keeper")).toMatchObject({ standing: true, speaks: ["@gm"] });
  const plain = views.find((view) => view.name === "plain");
  expect(plain).not.toHaveProperty("standing");
  expect(plain).not.toHaveProperty("speaks");
});
