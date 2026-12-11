// The reading tools give as much as they are asked for (plan 3.2 §7.1): the whole, which is what
// each gives when asked for nothing; a part, by lines; or the gist, which is the record's own line
// where it keeps one and the text's first line where it keeps none. What is not the whole says how
// much it is of how much and the call that reads the rest, in the tool answers' own lines. Over the
// folder host's seeded lore, with a long entry, a long message and a long note laid beside it.
// Everything is invented.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatMessage, ChatPort, JsonObject, LoreEntry, ToolCtx } from "../../../src/contract";
import type { Fields } from "../../../src/files/api";
import { KIT_SEED } from "../../../src/testing/kit";
import { fileFind, fileRead } from "../../../src/tools";
import type { Words } from "../../../src/tools/kit";
import type { PullSizes } from "../../../src/tools/pull";
import { type Bench, bench, LEAD, SCOPE, SIZES, textOf } from "./support";

let b: Bench;
let words: Words;
let notes: string;

/** Thirty lines, each telling its own number. */
const LINES = Array.from({ length: 30 }, (_, i) => `Fixture line ${i + 1}: the keeper trims the wick and writes the hour in the log.`);
const LONG_TEXT = LINES.join("\n");
/** A long entry the host keeps a gist of, and one it keeps none of. */
const KEPT: LoreEntry = { id: "e-201", source: "Kit Coast Book", title: "The Keeper's Log", keys: ["log"], text: LONG_TEXT, gist: "Fixture gist: thirty nights of the keeper's log, none of them quiet." };
const BARE: LoreEntry = { id: "e-202", source: "Kit Coast Book", title: "The Second Log", keys: ["second"], text: LONG_TEXT };
const LIGHTHOUSE = KIT_SEED.lore.find((e) => e.id === "e-101")!;

/** A part small enough that the long text takes several: 320 characters. */
const SMALL: PullSizes = { partTokens: 100, charsPerToken: SIZES.charsPerToken };
const tokens = (chars: number, sizes: PullSizes = SIZES): number => Math.ceil(chars / sizes.charsPerToken);

/** A line of the tool answers' file, filled in; it must be there, or the answer would not say it. */
function worded(name: string, fields: Fields): string {
  const text = words(name, fields);
  if (text === undefined || text === "") throw new Error(`The tool answers' file has no line ${name}.`);
  return text;
}

const ctx = (): ToolCtx => ({ scope: SCOPE, agent: LEAD, run: "kit-run", callId: "call-1", signal: new AbortController().signal, onUpdate: () => {} });

beforeAll(async () => {
  b = await bench();
  notes = (await b.host.files.places(SCOPE)).notes;
  const lines = await b.guidance.part("tool-notices");
  words = (name, fields) => (lines?.format === "lines" ? lines.line(name, fields) : undefined);
  for (const entry of [KEPT, BARE]) await writeFile(join(b.host.dir, "host", "lore", `${entry.id}.json`), JSON.stringify(entry), "utf8");
  expect(await b.host.files.write(SCOPE, `${notes}log.md`, { op: "write", text: `${LONG_TEXT}\n` }, LEAD)).toMatchObject({ status: "written" });
});
afterAll(() => b.close());

describe("lore_read", () => {
  const read = async (args: JsonObject, sizes?: PullSizes): Promise<string> => textOf(await b.call("lore_read", args, sizes === undefined ? {} : { extra: { sizes: () => sizes } }));
  const head = "[e-201] The Keeper's Log (Kit Coast Book). Keys: log";

  test("asked for nothing it gives the entry in full, and asked for the whole it gives the same", async () => {
    const plain = await read({ ids: ["e-201"] });
    expect(plain).toBe(`${head}\n${LONG_TEXT}`);
    expect(await read({ ids: ["e-201"], how: "whole" })).toBe(plain);
  });

  test("the gist is the host's own line for the entry, with the size of the whole and the call that reads it", async () => {
    expect(await read({ ids: ["e-201"], how: "gist" })).toBe([head, KEPT.gist, worded("pull_gist", { tool: "lore_read", lines: 30, tokens: tokens(LONG_TEXT.length) })].join("\n"));
  });

  test("where the host keeps no gist it says so and gives the first line; an entry of one line is given as it is", async () => {
    expect(await read({ ids: ["e-202"], how: "gist" })).toBe(["[e-202] The Second Log (Kit Coast Book). Keys: second", LINES[0], worded("pull_no_gist", { tool: "lore_read", lines: 30, tokens: tokens(LONG_TEXT.length) })].join("\n"));
    expect(await read({ ids: ["e-101"], how: "gist" })).toBe(await read({ ids: ["e-101"] }));
    expect(await read({ ids: ["e-101"], how: "gist" })).toContain(LIGHTHOUSE.text);
  });

  test("a part is the lines asked for, and says which lines they are of how many", async () => {
    const shown = LINES.slice(2, 5).join("\n");
    expect(await read({ ids: ["e-201"], how: "part", start: 3, end: 5 })).toBe([head, shown, worded("pull_part", { tool: "lore_read", from: 3, to: 5, lines: 30, shown: tokens(shown.length), tokens: tokens(LONG_TEXT.length) })].join("\n"));
    // A part that is all of the entry is the entry, with nothing said under it.
    expect(await read({ ids: ["e-201"], how: "part", start: 1, end: 30 })).toBe(`${head}\n${LONG_TEXT}`);
    // Lines past its end: none are given, and the line says how long it is.
    expect(await read({ ids: ["e-201"], how: "part", start: 40 })).toBe([head, worded("pull_past", { tool: "lore_read", lines: 30, tokens: tokens(LONG_TEXT.length) })].join("\n"));
  });

  test("with no last line named a part holds what the setting gives it, and reading on from where each ended gives every line once", async () => {
    const got: string[] = [];
    let start = 1;
    let parts = 0;
    while (start <= LINES.length) {
      const answer = await read({ ids: ["e-201"], how: "part", start }, SMALL);
      const body = answer.split("\n").slice(1);
      const note = /^\[Lines (\d+) to (\d+) of 30 shown/.exec(body.at(-1) ?? "");
      const lines = note === null ? body : body.slice(0, -1);
      expect(lines.join("\n").length).toBeLessThanOrEqual(SMALL.partTokens * SMALL.charsPerToken);
      if (note !== null) expect([Number(note[1]), Number(note[2])]).toEqual([start, start + lines.length - 1]);
      got.push(...lines);
      start += lines.length;
      parts++;
    }
    expect(got).toEqual(LINES);
    expect(parts).toBeGreaterThan(3);
  });

  test("only an entry read in full is kept for the session: a gist or a part is not the entry", async () => {
    const kept: string[] = [];
    const extra = { keepLore: (_ctx: ToolCtx, entry: LoreEntry) => void kept.push(entry.id) };
    await b.call("lore_read", { ids: ["e-201"], how: "gist" }, { extra });
    await b.call("lore_read", { ids: ["e-201"], how: "part", start: 1, end: 2 }, { extra });
    expect(kept).toEqual([]);
    await b.call("lore_read", { ids: ["e-201"], how: "whole" }, { extra });
    await b.call("lore_read", { ids: ["e-202"] }, { extra });
    expect(kept).toEqual(["e-201", "e-202"]);
  });

  test("the folder host gives the gist its lore file holds, and none where the file has none", async () => {
    const [kept, bare] = await b.host.lore.read(SCOPE, ["e-201", "e-202"], LEAD);
    expect(kept?.gist).toBe(KEPT.gist);
    expect(bare !== undefined && "gist" in bare).toBe(false);
  });
});

describe("chat_read", () => {
  const SHORT = "Fixture: one line and no more.";
  const messages: ChatMessage[] = [
    { id: "m-long", index: 0, role: "assistant", name: "Wren", text: LONG_TEXT },
    { id: "m-short", index: 1, role: "user", name: "Tamsin", text: SHORT },
  ];
  const chat: ChatPort = {
    info: async () => ({ length: messages.length, hiddenReadable: false, ranges: {} }),
    read: async (_scope, range) => messages.slice(range.from, range.to),
    position: async (_scope, id) => messages.find((m) => m.id === id)?.index,
    search: async () => [],
  };
  const read = async (args: JsonObject): Promise<string[]> => textOf(await b.call("chat_read", args, { extra: { env: { ...b.host, chat } } })).split("\n\n");

  test("asked for nothing it gives each message in full; a part is each message's lines, with the line that says so under a message cut", async () => {
    const [, long, short] = await read({});
    expect(long).toBe(`#0 (m-long) Wren: ${LONG_TEXT}`);
    expect(short).toBe(`#1 (m-short) Tamsin: ${SHORT}`);

    const shown = LINES.slice(0, 2).join("\n");
    const [, cut, whole] = await read({ how: "part", start: 1, end: 2 });
    expect(cut).toBe([`#0 (m-long) Wren: ${shown}`, worded("pull_part", { tool: "chat_read", from: 1, to: 2, lines: 30, shown: tokens(shown.length), tokens: tokens(LONG_TEXT.length) })].join("\n"));
    expect(whole).toBe(short ?? "");
  });

  test("the chat keeps no gist of a message: asked for one it gives the first line and says so, and a message of one line as it is", async () => {
    const [, long, short] = await read({ how: "gist" });
    expect(long).toBe([`#0 (m-long) Wren: ${LINES[0]}`, worded("pull_no_gist", { tool: "chat_read", lines: 30, tokens: tokens(LONG_TEXT.length) })].join("\n"));
    expect(short).toBe(`#1 (m-short) Tamsin: ${SHORT}`);
  });
});

describe("file_read and file_find", () => {
  const tools = (sizes: PullSizes = SIZES) => ({ read: fileRead({ files: b.host.files, words, texts: new Map(), sizes: () => sizes }), find: fileFind({ files: b.host.files, words, texts: new Map(), sizes: () => sizes }) });
  const bytes = LONG_TEXT.length + 1;

  test("lines asked for with no way of reading named come back as they are in the file, with nothing under them", async () => {
    expect(textOf(await tools().read.run({ path: `${notes}log.md`, start: 3, end: 5 }, ctx()))).toBe(`${LINES.slice(2, 5).join("\n")}\n`);
    expect(textOf(await tools().read.run({ path: `${notes}log.md` }, ctx()))).toBe(`${LONG_TEXT}\n`);
  });

  test("a part says which lines of the file it is; with no last line named it holds what the setting gives it; the whole file as a part has nothing under it", async () => {
    const named = LINES.slice(9, 12).join("\n");
    expect(textOf(await tools().read.run({ path: `${notes}log.md`, how: "part", start: 10, end: 12 }, ctx()))).toBe(`${named}\n${worded("pull_part", { tool: "file_read", from: 10, to: 12, lines: 30, shown: tokens(named.length + 1), tokens: tokens(bytes) })}`);

    const open = textOf(await tools(SMALL).read.run({ path: `${notes}log.md`, how: "part", start: 10 }, ctx())).split("\n");
    const note = /^\[Lines 10 to (\d+) of 30 shown/.exec(open.at(-1) ?? "");
    expect(open.slice(0, -1)).toEqual(LINES.slice(9, Number(note?.[1])));
    expect(open.slice(0, -1).join("\n").length).toBeLessThanOrEqual(SMALL.partTokens * SMALL.charsPerToken);
    expect(Number(note?.[1])).toBeGreaterThan(10);

    expect(textOf(await tools().read.run({ path: `${notes}log.md`, how: "part" }, ctx()))).toBe(`${LONG_TEXT}\n`);
  });

  test("a file has no gist: asked for one it gives the first line, says so, and gives the file's size", async () => {
    expect(textOf(await tools().read.run({ path: `${notes}log.md`, how: "gist" }, ctx()))).toBe(`${LINES[0]}\n${worded("pull_no_gist", { tool: "file_read", lines: 30, tokens: tokens(bytes) })}`);
  });

  test("a file's size is counted in characters, as the part shown is, whatever its script: a text of characters that take several bytes each is not counted larger than it is", async () => {
    // Thirty lines of a script whose every letter takes three bytes: the file's bytes are about three times its characters.
    const lines = Array.from({ length: 30 }, (_, i) => `${"燈台守は灯芯を整え、時刻を日誌に書く。".repeat(3)}${i + 1}`);
    const text = `${lines.join("\n")}\n`;
    expect(await b.host.files.write(SCOPE, `${notes}nisshi.md`, { op: "write", text }, LEAD)).toMatchObject({ status: "written" });
    // The gist reads the whole: its size is the characters it has.
    expect(textOf(await tools().read.run({ path: `${notes}nisshi.md`, how: "gist" }, ctx()))).toBe(`${lines[0]}\n${worded("pull_no_gist", { tool: "file_read", lines: 30, tokens: tokens(text.length) })}`);
    // A part reads its lines alone: the whole's size is worked out from the file's bytes at those lines' rate, and comes to the same count within a token or two.
    const part = textOf(await tools().read.run({ path: `${notes}nisshi.md`, how: "part", start: 10, end: 12 }, ctx()));
    const said = /about (\d+) of (\d+) tokens/.exec(part);
    expect(Number(said?.[1])).toBe(tokens(lines.slice(9, 12).join("\n").length + 1));
    expect(Math.abs(Number(said?.[2]) - tokens(text.length))).toBeLessThanOrEqual(2);
  });

  test("a listing gives each file with its size", async () => {
    const listed = textOf(await tools().find.run({ by: "list", path: notes }, ctx())).split("\n");
    expect(listed).toContain(worded("hit_file", { path: `${notes}log.md`, bytes, tokens: tokens(bytes) }));
  });

  test("a part of a large file is read without the whole being read as text, and the whole is read past Pi's own cut of a read", async () => {
    // Twenty thousand lines, past the two thousand lines and fifty kilobytes Pi's read cuts at of its own.
    const many = Array.from({ length: 20_000 }, (_, i) => `Fixture tally ${i + 1}: a barrel of oil.`);
    const text = `${many.join("\n")}\n`;
    expect(await b.host.files.write(SCOPE, `${notes}tally.md`, { op: "write", text }, LEAD)).toMatchObject({ status: "written" });
    const asked: string[] = [];
    const files = { ...b.host.files, read: (...args: Parameters<typeof b.host.files.read>) => (asked.push(args[1]), b.host.files.read(...args)) };
    const read = fileRead({ files, words, texts: new Map(), sizes: () => SMALL });
    const part = textOf(await read.run({ path: `${notes}tally.md`, how: "part" }, ctx())).split("\n");
    const note = /^\[Lines 1 to (\d+) of 20000 shown/.exec(part.at(-1) ?? "");
    expect(part.slice(0, -1)).toEqual(many.slice(0, Number(note?.[1])));
    expect(part.slice(0, -1).join("\n").length).toBeLessThanOrEqual(SMALL.partTokens * SMALL.charsPerToken);
    expect(asked).toEqual([]);
    expect(textOf(await read.run({ path: `${notes}tally.md` }, ctx()))).toBe(text);
  });

  test("a leading UTF-8 byte-order mark is stripped from a text file", async () => {
    const body = "Fixture note: after the byte-order mark.\n";
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from(body, "utf8")]);
    expect(await b.host.files.write(SCOPE, `${notes}marked.md`, { op: "bytes", data: withBom }, LEAD)).toMatchObject({ status: "written" });
    expect(textOf(await tools().read.run({ path: `${notes}marked.md` }, ctx()))).toBe(body);
  });

  test("how: whole honors start and end line ranges without partTokens clipping or a partial-read note", async () => {
    const big = Array.from({ length: 200 }, (_, i) => `Fixture ledger line ${i + 1}: the harbor watch logs tide, wind, and lantern oil.`);
    const fullText = `${big.join("\n")}\n`;
    expect(await b.host.files.write(SCOPE, `${notes}ledger.md`, { op: "write", text: fullText }, LEAD)).toMatchObject({ status: "written" });

    // A 30-line slice well past line 100 that exceeds SMALL.partTokens (100 tokens = ~320 chars): returned whole, unclipped, with no note.
    const slice = `${big.slice(100, 130).join("\n")}\n`;
    expect(slice.length).toBeGreaterThan(SMALL.partTokens * SMALL.charsPerToken);
    expect(textOf(await tools(SMALL).read.run({ path: `${notes}ledger.md`, start: 101, end: 130, how: "whole" }, ctx()))).toBe(slice);

    // start without end with how: whole reads from start to EOF, unclipped, with no note.
    const tail = `${big.slice(180).join("\n")}\n`;
    expect(tail.length).toBeGreaterThan(SMALL.partTokens * SMALL.charsPerToken);
    expect(textOf(await tools(SMALL).read.run({ path: `${notes}ledger.md`, start: 181, how: "whole" }, ctx()))).toBe(tail);

    // how: whole with no start/end still reads the entire file from line 1.
    expect(textOf(await tools(SMALL).read.run({ path: `${notes}ledger.md`, how: "whole" }, ctx()))).toBe(fullText);

    // how: gist still reads from line 1 even if start/end are passed; how: part keeps its partial-read note; unset how keeps range behavior.
    expect(textOf(await tools(SMALL).read.run({ path: `${notes}ledger.md`, start: 101, end: 130, how: "gist" }, ctx()))).toBe(`${big[0]}\n${worded("pull_no_gist", { tool: "file_read", lines: 200, tokens: tokens(fullText.length, SMALL) })}`);
    expect(textOf(await tools(SMALL).read.run({ path: `${notes}ledger.md`, start: 101, end: 130, how: "part" }, ctx()))).toBe(`${slice}${worded("pull_part", { tool: "file_read", from: 101, to: 130, lines: 200, shown: tokens(slice.length, SMALL), tokens: tokens(fullText.length, SMALL) })}`);
    expect(textOf(await tools(SMALL).read.run({ path: `${notes}ledger.md`, start: 101, end: 130 }, ctx()))).toBe(slice);
  });
});
