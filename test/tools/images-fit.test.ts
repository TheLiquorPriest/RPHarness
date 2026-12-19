// CONTRACT §4.3. Invented solid PNG, real Pi Durable hooks and WASM worker.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { createRphFitImagesExtension } from "../../src/tools/images/index.ts";
import { ctx, seat } from "../core/session.ts";

function png() {
  const word = (n: number) => Buffer.from([n >>> 24, n >>> 16, n >>> 8, n]);
  function chunk(name: string, payload: Buffer) {
    const data = Buffer.concat([Buffer.from(name), payload]);
    return Buffer.concat([word(payload.length), data, word(crc32(data))]);
  }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.concat([word(64), word(32), Buffer.from([8, 2, 0, 0, 0])])),
    chunk("IDAT", deflateSync(Buffer.alloc(32 * (64 * 3 + 1)))), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}
const source = { type: "image", mimeType: "image/png", data: png() } as const;
const resize = { maxWidth: 16, maxHeight: 8, maxBytes: 256 };
function check(data: string) {
  assert.notEqual(data, source.data);
  assert(data.length <= resize.maxBytes);
  const bytes = Buffer.from(data, "base64");
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [16, 8]);
}

test("user and tool images fit the active model before dispatch and survive reopen at the fitted size", async () => {
  const fit = createRphFitImagesExtension();
  const tool = defineTool({ name: "sketch", description: "Draw", parameters: obj({}), replay: "safe",
    async execute() { return { output: [source] }; } });
  const session = await seat({ extensions: [defineExtension({ name: "drawing", tools: [tool] }), fit] });
  try {
    const model = session.faux.getModel();
    model.inputLimits = { images: { resize } };
    const content = await fit.fitInput([source], model);
    let count = 0;
    session.faux.setResponses([fauxAssistantMessage(fauxToolCall("sketch", {}), { stopReason: "toolUse" }),
      ({ messages }) => {
        for (const message of messages) if (typeof message.content !== "string") {
          for (const part of message.content) if (part.type === "image") { check(part.data); count++; }
        }
        return fauxAssistantMessage("done");
      }]);
    const submission = await session.root.submit({ type: "input", content }, ctx);
    assert.equal((await submission.wait(ctx)).status, "done");
    assert.equal(count, 2);
    const { root } = await session.reopen();
    const messages = (await root.context(ctx)).messages;
    assert(!JSON.stringify(messages).includes(source.data));
    assert.equal(messages.filter(m => typeof m.content !== "string" && m.content.some(b => b.type === "image")).length, 2);
  } finally { await session.close(); }
});

test("standalone worker uses sibling WASM and releases the queue after an aborted decode", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fit-images-"));
  try {
    for (const [entry, file] of [["worker", "pi-images-worker"], ["processor", "processor"]]) {
      execFileSync("bun", ["build", resolve(import.meta.dirname, "../../src/tools/images/" + entry + ".ts"),
        "--target=node", "--outfile", join(dir, file + ".js")]);
    }
    await copyFile(new URL(import.meta.resolve("@earendil-works/pi-images/pi-images.wasm")), join(dir, "photon_rs_bg.wasm"));
    const bundle: typeof import("../../src/tools/images/processor.ts") = await import(pathToFileURL(join(dir, "processor.js")).href);
    const processor = bundle.createBundledPiImages();
    const bytes = Buffer.from(source.data, "base64");
    const controller = new AbortController();
    const first = processor.prepare(bytes, source.mimeType, resize, controller.signal);
    const next = processor.prepare(bytes, source.mimeType, resize);
    await Promise.resolve();
    controller.abort();
    await assert.rejects(first, { name: "AbortError" });
    check((await next)!.data);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
