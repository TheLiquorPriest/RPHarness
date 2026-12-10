// What `file_write` answers once a change went through (§6.8: "every write answer says what changed,
// what it now looks like"): the text as it now stands after a write or an append, the lines it
// changed, each with its number, after an edit; so no `file_read` is needed after it, and a long
// file's answer is clipped as every result is. Everything here is invented.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AgentRef, JsonObject, ToolCtx } from "../../src/contract";
import type { Fields } from "../../src/files/api";
import { fileWrite, toolTextOf } from "../../src/tools";
import type { OwnTool, Words } from "../../src/tools/kit";
import { type Bench, bench, LEAD, SCOPE, SIZES, textOf, turnGate } from "./base/support";

let b: Bench;
let write: OwnTool;
let words: Words;
let notes: string;

/** A line of the tool answers' file, filled in; it must be there, or the answer would not say it. */
function worded(name: string, fields: Fields): string {
  const text = words(name, fields);
  if (text === undefined || text === "") throw new Error(`The tool answers' file has no line ${name}.`);
  return text;
}

beforeAll(async () => {
  b = await bench();
  notes = (await b.host.files.places(SCOPE)).notes;
  const lines = await b.guidance.part("tool-notices");
  words = (name, fields) => (lines?.format === "lines" ? lines.line(name, fields) : undefined);
  write = fileWrite({ files: b.host.files, words, texts: new Map(), sizes: () => SIZES });
});
afterAll(() => b.close());

async function call(args: JsonObject) {
  const ctx: ToolCtx = { scope: SCOPE, agent: LEAD, run: "kit-run", callId: "call-1", signal: new AbortController().signal, onUpdate: () => {} };
  return write.run(args, ctx);
}

const LEDGER = "Lamp oil: two barrels.\nRope: one coil.\nSalt: a sack.\nFlint: six.\n";

describe("file_write", () => {
  test("a write and an append answer with the text as it now stands", async () => {
    const path = `${notes}ledger.md`;
    const first = textOf(await call({ path, op: "write", text: LEDGER }));
    expect(first).toBe([worded("wrote", { path, bytes: LEDGER.length }), worded("now_text", { path, lines: 4, bytes: LEDGER.length }), LEDGER.slice(0, -1)].join("\n"));

    const now = `${LEDGER}Nets: mended.\n`;
    const second = textOf(await call({ path, op: "append", text: "Nets: mended.\n" }));
    expect(second).toBe([worded("appended", { path, bytes: now.length }), worded("now_text", { path, lines: 5, bytes: now.length }), now.slice(0, -1)].join("\n"));
  });

  test("an edit's answer shows the new text at its lines, and no file_read is needed to see it", async () => {
    const path = `${notes}ledger-edit.md`;
    await call({ path, op: "write", text: LEDGER });

    const one = LEDGER.replace("two", "three");
    expect(textOf(await call({ path, op: "edit", old: "two", new: "three" }))).toBe(
      [worded("edited", { path, bytes: one.length }), worded("now_stretch", { path, lines: 4, bytes: one.length, from: 1, to: 1 }), worded("now_line", { line: 1, text: "Lamp oil: three barrels." })].join("\n"),
    );

    // Several lines in place of two: every one is shown, numbered where it now is.
    const several = one.replace("Rope: one coil.\nSalt: a sack.\n", "Rope: one coil, wet.\nTar: a tin.\nSalt: two sacks.\n");
    expect(textOf(await call({ path, op: "edit", old: "Rope: one coil.\nSalt: a sack.\n", new: "Rope: one coil, wet.\nTar: a tin.\nSalt: two sacks.\n" }))).toBe(
      [
        worded("edited", { path, bytes: several.length }),
        worded("now_stretch", { path, lines: 5, bytes: several.length, from: 2, to: 4 }),
        ...["Rope: one coil, wet.", "Tar: a tin.", "Salt: two sacks."].map((text, at) => worded("now_line", { line: 2 + at, text })),
      ].join("\n"),
    );

    // An edit made everywhere the text is shows the stretch from the first change to the last.
    const twice = "A barrel of oil.\nA coil of rope.\nA sack of salt.\nAnother barrel, empty.\n";
    const spread = `${notes}ledger-all.md`;
    await call({ path: spread, op: "write", text: twice });
    const casks = twice.split("barrel").join("cask");
    expect(textOf(await call({ path: spread, op: "edit", old: "barrel", new: "cask", all: true }))).toBe(
      [
        worded("edited", { path: spread, bytes: casks.length }),
        worded("now_stretch", { path: spread, lines: 4, bytes: casks.length, from: 1, to: 4 }),
        ...casks.slice(0, -1).split("\n").map((text, at) => worded("now_line", { line: 1 + at, text })),
      ].join("\n"),
    );

    // Lines taken out and none put in: it says where the cut is, and how many lines are left.
    const left = several.replace("Tar: a tin.\n", "");
    expect(textOf(await call({ path, op: "edit", old: "Tar: a tin.\n", new: "" }))).toBe([worded("edited", { path, bytes: left.length }), worded("now_removed", { path, lines: 4, bytes: left.length, at: 3 })].join("\n"));
    const read = await b.host.files.read(SCOPE, path);
    expect(read.status === "read" ? read.text : "").toBe(left);
  });

  test("a delete, and a change that did not go through, answer as they did", async () => {
    const path = `${notes}ledger-gone.md`;
    await call({ path, op: "write", text: "Gone soon.\n" });
    expect(textOf(await call({ path, op: "delete" }))).toBe(worded("deleted", { path }));
    expect(textOf(await call({ path, op: "edit", old: "x", new: "y" }))).toBe(worded("no_file", { path }));
  });

  test("a long file's answer is clipped as a result is, and its size is still said", async () => {
    const path = `${notes}long-note.md`;
    const body = `${Array.from({ length: 400 }, (_, i) => `Entry ${i + 1}: the tide table for the ${i + 1}th day.`).join("\n")}\n`;
    const result = await call({ path, op: "write", text: body });
    const gate = await turnGate(b, { clipChars: 300 });
    const read = textOf((await gate.after({ agent: LEAD, callId: "call-long", tool: "file_write", args: { path, op: "write", text: body } }, result)).result);

    const head = worded("wrote", { path, bytes: body.length });
    expect(read.startsWith(head)).toBe(true);
    expect(read).not.toContain("Entry 400");
    expect(read).toContain(`300 of ${textOf(result).length} characters`);
  });

  test("one call edits a file in three places, as the calling agent, and the answer shows each stretch it changed at its lines", async () => {
    const path = `${notes}ledger-three.md`;
    const before = "Lamp oil: two barrels.\nRope: one coil.\nSalt: a sack.\nFlint: six.\nNets: four.\nTar: a pot.\nCanvas: a bolt.\nPitch: a cask.\n";
    await call({ path, op: "write", text: before });
    const by: unknown[] = [];
    const files = { ...b.host.files, write: (...args: Parameters<typeof b.host.files.write>) => (by.push(args[3]), b.host.files.write(...args)) };
    const three = fileWrite({ files, words, texts: new Map(), sizes: () => SIZES });
    const ctx: ToolCtx = { scope: SCOPE, agent: LEAD, run: "kit-run", callId: "call-3", signal: new AbortController().signal, onUpdate: () => {} };
    const answer = textOf(await three.run({ path, op: "edit", edits: [{ old: "two barrels", new: "three barrels" }, { old: "a sack", new: "two sacks" }, { old: "a cask", new: "a keg" }] }, ctx));
    const now = before.replace("two barrels", "three barrels").replace("a sack", "two sacks").replace("a cask", "a keg");
    const read = await b.host.files.read(SCOPE, path);
    expect(read.status === "read" ? read.text : "").toBe(now);
    expect(by).toEqual([LEAD]);
    const fields = { path, lines: 8, bytes: now.length };
    expect(answer).toBe(
      [
        worded("edited", { path, bytes: now.length }),
        worded("now_stretch", { ...fields, from: 1, to: 1 }),
        worded("now_line", { line: 1, text: "Lamp oil: three barrels." }),
        worded("now_stretch", { ...fields, from: 3, to: 3 }),
        worded("now_line", { line: 3, text: "Salt: two sacks." }),
        worded("now_stretch", { ...fields, from: 8, to: 8 }),
        worded("now_line", { line: 8, text: "Pitch: a keg." }),
      ].join("\n"),
    );
  });

  test("two agents changing one file at once, each naming it its own way, wait in one queue: neither change is lost", async () => {
    const path = `${notes}ledger-both.md`;
    await call({ path, op: "write", text: "Lamp oil: two barrels.\nRope: one coil.\n" });
    // The first write the port is asked to make is held until the second agent's call has asked of the file by its own spelling, so that the second edit comes while the first is under way.
    const asked = Promise.withResolvers<void>();
    let held = true;
    const files = {
      ...b.host.files,
      readBytes: (...args: Parameters<typeof b.host.files.readBytes>) => {
        if (args[1].startsWith("./")) asked.resolve();
        return b.host.files.readBytes(...args);
      },
      write: async (...args: Parameters<typeof b.host.files.write>) => {
        if (held) {
          held = false;
          await asked.promise;
        }
        return b.host.files.write(...args);
      },
    };
    const edit = fileWrite({ files, words, texts: new Map(), sizes: () => SIZES });
    const as = (agent: AgentRef): ToolCtx => ({ scope: SCOPE, agent, run: "kit-run", callId: `call-${agent.id}`, signal: new AbortController().signal, onUpdate: () => {} });
    const [first, second] = await Promise.all([
      edit.run({ path, op: "edit", old: "two barrels", new: "three barrels" }, as(LEAD)),
      edit.run({ path: `./${path}`, op: "edit", edits: [{ old: "one coil", new: "two coils" }] }, as({ id: "mara-1", definition: "mara" })),
    ]);
    expect([first.error, second.error]).toEqual([undefined, undefined]);
    const read = await b.host.files.read(SCOPE, path);
    expect(read.status === "read" ? read.text : "").toBe("Lamp oil: three barrels.\nRope: two coils.\n");
  });

  test("edits that cannot apply change nothing and say which edit and why, from what Pi's edit found; a list beside old, new or all, an empty one, or an empty old text asks for what to give", async () => {
    const path = `${notes}ledger-unapplied.md`;
    await call({ path, op: "write", text: LEDGER });
    const unchanged = async () => {
      const read = await b.host.files.read(SCOPE, path);
      expect(read.status === "read" ? read.text : "").toBe(LEDGER);
    };
    const failed = async (args: JsonObject, line: string) => {
      const answer = await call({ path, op: "edit", ...args });
      expect(textOf(answer)).toBe(line);
      expect(answer.error).toBe(true);
      await unchanged();
    };
    await failed({ edits: [{ old: "Rope", new: "Twine" }, { old: "Pitch", new: "Tar" }] }, worded("no_match", { path, edit: 2 }));
    await failed({ edits: [{ old: "Salt", new: "Sugar" }, { old: ": ", new: " - " }] }, worded("several", { path, matches: 4, edit: 2 }));
    await failed({ edits: [{ old: "Lamp oil: two", new: "Lamp oil: three" }, { old: "two barrels.", new: "three barrels." }] }, worded("overlap", { path, edits: [1, 2] }));
    await failed({ old: "Rope", new: "Rope" }, worded("unchanged", { path }));
    await failed({ edits: [{ old: "Rope", new: "Rope" }] }, worded("unchanged", { path }));
    await failed({ old: ": ", new: " - " }, worded("several", { path, matches: 4 }));
    await failed({ old: "Pitch", new: "Tar" }, worded("no_match", { path }));
    await failed({ edits: [{ old: "Rope", new: "Twine" }], old: "Salt" }, worded("needs", { op: "edit", fields: ["edits"] }));
    await failed({ edits: [] }, worded("needs", { op: "edit", fields: ["edits"] }));
    await failed({ edits: [{ old: "", new: "Twine" }] }, worded("needs", { op: "edit", fields: ["edits"] }));
    await failed({ old: "", new: "Twine" }, worded("needs", { op: "edit", fields: ["old"] }));
  });

  test("file_write's file describes edits and its old and new fields in the tool's schema", async () => {
    const text = toolTextOf(await b.guidance.tool("file_write"));
    expect(text).toBeDefined();
    const described = fileWrite({ files: b.host.files, words, texts: new Map([["file_write", text!]]), sizes: () => SIZES });
    const properties = described.parameters["properties"] as Record<string, JsonObject>;
    const edits = properties["edits"] as { description?: string; items?: { properties?: Record<string, { description?: string }> } };
    expect(edits.description).toBe(text!.arguments["edits"]);
    expect(edits.items?.properties?.["old"]?.description).toBe(text!.arguments["edits.old"]);
    expect(edits.items?.properties?.["new"]?.description).toBe(text!.arguments["edits.new"]);
    expect((edits.description ?? "").length).toBeGreaterThan(0);
    expect((edits.items?.properties?.["old"]?.description ?? "").length).toBeGreaterThan(0);
    expect((edits.items?.properties?.["new"]?.description ?? "").length).toBeGreaterThan(0);
  });

  describe("an edit is exact: no byte outside the text asked changes, and an old text not in the file as it is changes nothing", () => {
    /** A paragraph of one line with curly quotes, an em dash, an ellipsis, a no-break space and two trailing spaces, beside another such. */
    const PROSE = "\u201CThe lamp\u2019s lit,\u201D she said \u2014 and waited\u2026 the\u00A0tide turned.  \nHe said \u201Cno\u201D \u2014 twice\u2026  \n";
    const bytesOf = async (path: string): Promise<Buffer> => {
      const read = await b.host.files.readBytes(SCOPE, path);
      return Buffer.from(read.status === "bytes" ? read.data : new Uint8Array());
    };

    test("an exact old text changes only the stretch asked; every other byte of the file is as it was", async () => {
      const path = `${notes}prose-exact.md`;
      await call({ path, op: "write", text: PROSE });
      const answer = await call({ path, op: "edit", edits: [{ old: "and waited", new: "and wept" }] });
      expect(answer.error).toBeUndefined();
      expect((await bytesOf(path)).equals(Buffer.from(PROSE.replace("and waited", "and wept"), "utf8"))).toBe(true);
    });

    test("an old text typed with a straight quote where the file has a curly one is no match, the file byte for byte as it was", async () => {
      const path = `${notes}prose-straight.md`;
      await call({ path, op: "write", text: PROSE });
      const answer = await call({ path, op: "edit", edits: [{ old: "The lamp's lit", new: "The lamp's out" }] });
      expect(textOf(answer)).toBe(worded("no_match", { path, edit: 1 }));
      expect(answer.error).toBe(true);
      expect((await bytesOf(path)).equals(Buffer.from(PROSE, "utf8"))).toBe(true);
    });

    test("of several edits in one call, one not exact: none is made", async () => {
      const path = `${notes}prose-several.md`;
      await call({ path, op: "write", text: PROSE });
      const answer = await call({ path, op: "edit", edits: [{ old: "and waited", new: "and wept" }, { old: "He said \"no\"", new: "He said yes" }] });
      expect(textOf(answer)).toBe(worded("no_match", { path, edit: 2 }));
      expect((await bytesOf(path)).equals(Buffer.from(PROSE, "utf8"))).toBe(true);
    });
  });
});
