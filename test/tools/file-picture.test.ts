// file_read of a picture's file (a png, jpeg, gif or webp, by its name's ending) gives the picture
// itself, whole: its bytes as they are on disk, of its kind. Asked lines, a part, the gist or a
// question of it, it answers that a picture is read whole, and gives nothing of it. Everything here
// is invented.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { AgentRef, JsonObject, ToolCtx } from "../../src/contract";
import { fileRead } from "../../src/tools";
import type { Words } from "../../src/tools/kit";
import { type Bench, bench, SCOPE, SIZES } from "./base/support";

const MARA: AgentRef = { id: "mara-1", definition: "mara" };
/** Some bytes that are no text: what a picture's file holds. */
const BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x10, 0x80]);

let b: Bench;
let words: Words;
let path: string;

beforeAll(async () => {
  b = await bench();
  const lines = await b.guidance.part("tool-notices");
  words = (name, fields) => (lines?.format === "lines" ? lines.line(name, fields) : undefined);
  path = `${(await b.host.files.places(SCOPE, MARA)).own!}tide-chart.PNG`;
  expect(await b.host.files.write(SCOPE, path, { op: "bytes", data: BYTES }, MARA)).toMatchObject({ status: "written" });
});
afterAll(() => b.close());

function read(args: JsonObject) {
  const ctx: ToolCtx = { scope: SCOPE, agent: MARA, run: "kit-run", callId: "call-1", signal: new AbortController().signal, onUpdate: () => {} };
  return fileRead({ files: b.host.files, words, texts: new Map(), sizes: () => SIZES }).run(args, ctx);
}

test("file_read of a picture's file gives the picture whole, its bytes as they are on disk, of its kind", async () => {
  expect((await read({ path })).content).toEqual([{ type: "image", data: Buffer.from(BYTES).toString("base64"), mimeType: "image/png" }]);
  expect((await read({ path, how: "whole" })).content).toEqual([{ type: "image", data: Buffer.from(BYTES).toString("base64"), mimeType: "image/png" }]);
});

test("file_read asked lines, a part, the gist or a question of a picture's file answers that a picture is read whole, and gives nothing of it", async () => {
  const line = words("picture_range", { path });
  expect(line).toStartWith(`${path} is a picture`);
  const asks: JsonObject[] = [{ path, start: 2 }, { path, end: 3 }, { path, how: "part" }, { path, how: "gist" }, { path, question: "Fixture: what does it show?" }];
  for (const args of asks) {
    const answer = await read(args);
    expect(answer.content).toEqual([{ type: "text", text: line! }]);
    expect(answer.error).toBe(true);
  }
});
