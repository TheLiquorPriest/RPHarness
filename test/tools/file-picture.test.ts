// file_read of a file whose bytes are a picture of a kind a model takes (PNG, JPEG, GIF, WebP), as
// the harness's picture processor reads them, gives the picture itself, whole: its bytes as they are
// on disk, of its kind, whatever the file is named. Asked lines, a part, the gist, a question or a
// window of it, it answers that a picture is read whole, and gives nothing of it. A file named like a
// picture that holds none is read as any file is. Everything here is invented.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { AgentRef, JsonObject, Log, ToolCtx } from "../../src/contract";
import { Images } from "../../src/harness/images";
import { fileRead } from "../../src/tools";
import type { Words } from "../../src/tools/kit";
import { type Bench, bench, SCOPE, SIZES } from "./base/support";

const MARA: AgentRef = { id: "mara-1", definition: "mara" };
const quiet: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
/** A picture of one pixel. */
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const NOTES = "Fixture notes: the lamp was lit at dusk.\n";

let b: Bench;
let words: Words;
let own: string;

beforeAll(async () => {
  b = await bench();
  const lines = await b.guidance.part("tool-notices");
  words = (name, fields) => (lines?.format === "lines" ? lines.line(name, fields) : undefined);
  own = (await b.host.files.places(SCOPE, MARA)).own!;
  // A PNG's first eight bytes, then notes: what its first bytes say, its whole is not.
  const forged = Buffer.concat([Buffer.from(PIXEL, "base64").subarray(0, 8), Buffer.from(NOTES)]);
  for (const [name, data] of [["tide-chart.png", Buffer.from(PIXEL, "base64")], ["chart-copy.md", Buffer.from(PIXEL, "base64")], ["notes.png", Buffer.from(NOTES)], ["forged.png", forged]] as const) {
    expect(await b.host.files.write(SCOPE, `${own}${name}`, { op: "bytes", data: new Uint8Array(data) }, MARA)).toMatchObject({ status: "written" });
  }
});
afterAll(() => b.close());

function read(args: JsonObject) {
  const ctx: ToolCtx = { scope: SCOPE, agent: MARA, run: "kit-run", callId: "call-1", signal: new AbortController().signal, onUpdate: () => {} };
  return fileRead({ files: b.host.files, words, texts: new Map(), sizes: () => SIZES, pictures: new Images(quiet) }).run(args, ctx);
}

test("file_read of a file whose bytes are a picture gives the picture whole, its bytes as they are on disk, of its kind, whatever the file is named", async () => {
  const picture = [{ type: "image" as const, data: PIXEL, mimeType: "image/png" }];
  expect((await read({ path: `${own}tide-chart.png` })).content).toEqual(picture);
  expect((await read({ path: `${own}tide-chart.png`, how: "whole" })).content).toEqual(picture);
  expect((await read({ path: `${own}chart-copy.md` })).content).toEqual(picture);
});

test("a file named like a picture that holds none, or whose first bytes are a picture's and the rest not, is read as any file is", async () => {
  expect((await read({ path: `${own}notes.png` })).content).toEqual([{ type: "text", text: NOTES }]);
  expect((await read({ path: `${own}forged.png` })).content.map((part) => part.type)).toEqual(["text"]);
});

test("file_read asked lines, a part, the gist, a question or a window of a picture's file answers that a picture is read whole, and gives nothing of it", async () => {
  const path = `${own}tide-chart.png`;
  const line = words("picture_range", { path });
  expect(line).toStartWith(`${path} is a picture`);
  const asks: JsonObject[] = [{ path, start: 2 }, { path, end: 3 }, { path, how: "part" }, { path, how: "gist" }, { path, question: "Fixture: what does it show?" }, { path, into: { name: "charts" } }];
  for (const args of asks) {
    const answer = await read(args);
    expect(answer.content).toEqual([{ type: "text", text: line! }]);
    expect(answer.error).toBe(true);
  }
});
