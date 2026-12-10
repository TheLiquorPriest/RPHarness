// file_read of a file whose bytes are a picture of a kind a model takes (PNG, JPEG, GIF, WebP), as
// Pi's read tells it, or as the harness's picture processor reads it where Pi's read takes it for
// none (an animated PNG), gives the picture itself, whole: its bytes as they are on disk, of its
// kind, whatever the file is named, in the agent's own folder or in the notes. Asked lines, a part,
// the gist, a question or a window of it, it answers that a picture is read whole, and gives
// nothing of it. A file named like a picture that holds none is read as any file is. Everything
// here is invented.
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
/** The same pixel as an animated PNG of one frame (`acTL` and `fcTL` before its data), which Pi's read takes for no picture. */
const ANIMATED = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACGFjVEwAAAABAAAAALQt6aAAAAAaZmNUTAAAAAAAAAABAAAAAQAAAAAAAAAAAAEAAQAAVirfMQAAAA1JREFUeNpjZGD4Xw8AAocBgOtHupIAAAAASUVORK5CYII=";
/** A one-pixel 24-bit BMP picture (58 bytes: 14-byte file header, 40-byte DIB header, 4-byte row). */
const BMP = (() => {
  const bytes = new Uint8Array(58);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x42;
  bytes[1] = 0x4d;
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, 1, true);
  view.setInt32(22, 1, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(34, 4, true);
  bytes[54] = 0xff;
  return Buffer.from(bytes).toString("base64");
})();

let b: Bench;
let words: Words;
let own: string;
let notes: string;

beforeAll(async () => {
  b = await bench();
  const lines = await b.guidance.part("tool-notices");
  words = (name, fields) => (lines?.format === "lines" ? lines.line(name, fields) : undefined);
  own = (await b.host.files.places(SCOPE, MARA)).own!;
  notes = (await b.host.files.places(SCOPE)).notes;
  expect(await b.host.files.write(SCOPE, `${notes}harbour.png`, { op: "bytes", data: new Uint8Array(Buffer.from(PIXEL, "base64")) }, MARA)).toMatchObject({ status: "written" });
  // A PNG's first eight bytes, then notes: what its first bytes say, its whole is not.
  const forged = Buffer.concat([Buffer.from(PIXEL, "base64").subarray(0, 8), Buffer.from(NOTES)]);
  for (const [name, data] of [["tide-chart.png", Buffer.from(PIXEL, "base64")], ["chart-copy.md", Buffer.from(PIXEL, "base64")], ["notes.png", Buffer.from(NOTES)], ["forged.png", forged], ["beacon.png", Buffer.from(ANIMATED, "base64")], ["chart.bmp", Buffer.from(BMP, "base64")]] as const) {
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

test("a picture kept in the notes is read as the picture, whole", async () => {
  expect((await read({ path: `${notes}harbour.png` })).content).toEqual([{ type: "image", data: PIXEL, mimeType: "image/png" }]);
});

test("an animated PNG, which Pi's read takes for no picture, is still a picture: its bytes whole, never its bytes as text", async () => {
  const answer = await read({ path: `${own}beacon.png` });
  expect(answer.content).toEqual([{ type: "image", data: ANIMATED, mimeType: "image/png" }]);
  expect((await read({ path: `${own}beacon.png`, start: 2 })).content).toEqual([{ type: "text", text: words("picture_range", { path: `${own}beacon.png` })! }]);
});

test("a valid BMP picture is read as a picture whole, its bytes as they are on disk", async () => {
  const path = `${own}chart.bmp`;
  expect((await read({ path })).content).toEqual([{ type: "image", data: BMP, mimeType: "image/bmp" }]);
  expect((await read({ path, start: 2 })).content).toEqual([{ type: "text", text: words("picture_range", { path })! }]);
});
