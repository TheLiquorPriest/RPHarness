// PLAN §§2–5 W4. Invented files, MCP descriptors, scripts and PNG pixels
// exercise Pi Durable, Pi Codemode C1 and Pi Images on both runtimes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { defineTool } from "@earendil-works/pi-durable";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { obj, str } from "@earendil-works/pi-schema";
import { createBundledPiImages } from "../../src/tools/images/processor.ts";
import { guidanceText, result } from "../../src/tools/files/guidance-text.ts";
import { session } from "./session.ts";

test("layer precedence, CAS, shipped protection, traversal and structural omissions", async () => {
  const base = await mkdtemp(join(tmpdir(), "w4-"));
  const roots = { chat: join(base, "chat"), world: join(base, "world"), user: join(base, "user"), shipped: join(base, "shipped") };
  const s = await session({ files: { roots, unreached: ["never/**", p => p === "other"] } });
  try {
    for (const [name, root] of Object.entries(roots)) {
      await mkdir(root);
      await writeFile(join(root, "note"), name);
    }
    await mkdir(join(roots.chat, "never"));
    await writeFile(join(roots.chat, "never", "held"), "unseen");
    await writeFile(join(roots.user, "other"), "unseen");
    await symlink(roots.shipped, join(roots.chat, "alias"));
    const read = async (path: string) => JSON.parse(await s.invoke("file_read", { path }));
    const first = await read("note");
    assert.equal(first.text, "chat");
    assert.match(first.digest, /^[0-9a-f]{64}$/);
    const write = (path: string, more = {}) => s.invoke("file_write", { path, text: "new", ...more }).then(JSON.parse);
    assert.equal((await write("note", { layer: "shipped" })).code, "read_only");
    for (const path of ["never/held", "never/absent", "other", "../user/note", "/outside", "alias/note"]) {
      assert.deepEqual(await read(path), { code: "missing" });
      assert.deepEqual(await write(path), { code: "missing" });
    }
    assert.equal(await readFile(join(roots.shipped, "note"), "utf8"), "shipped");
    assert.deepEqual(JSON.parse(await s.invoke("file_find", {})).files, [{ path: "note", layer: "chat" }]);
    const args = { path: "note", expectedDigest: first.digest };
    const peer = await session({ files: { roots } });
    try {
      const writes = await Promise.all([s, peer].map((client, i) =>
        client.invoke("file_write", { ...args, text: String(i) }).then(JSON.parse)));
      assert.equal(writes.filter(w => w.code === "digest_mismatch").length, 1);
      const winner = writes.findIndex(w => w.digest);
      assert.equal((await read("note")).text, String(winner));
    } finally { await peer.close(); }
    assert.deepEqual(await write("note", args), { code: "digest_mismatch" });
    for (const lower of ["world", "user", "shipped"]) {
      await rm(join(roots[(await read("note")).layer as keyof typeof roots], "note"));
      assert.equal((await read("note")).layer, lower);
    }
    assert.equal((await write("folder/leaf")).digest, (await read("folder/leaf")).digest);
  } finally { await s.close(); await rm(base, { recursive: true }); }
});

test("deferred MCP discovery, nested call and persistent Codemode store", async () => {
  const name = "mcp__atlas__locate";
  const tool = defineTool({ name, deferred: true, description: "locate an island", parameters: obj({ id: str() }),
    structuredOutputSchema: {}, async execute({ id }) { return result({ found: id }); } });
  const s = await session({ codemode: {} }, [{ name: "atlas", tools: [tool] }]);
  try {
    const run = (code: string) => s.invoke("codemode", { code });
    assert.match(await run('text((await searchTools("island"))[0].name)'), /mcp__atlas__locate/);
    const match = JSON.parse(await s.invoke("tool_search", { query: "island", schemas: true })).matches[0];
    assert.equal(match.name, name);
    assert.equal(match.inputSchema.properties.id.type, "string");
    assert.match(await run('store("saved", await tools.mcp__atlas__locate({id:"north"})); text(load("saved"))'), /north/);
    assert.match(await run('text(load("saved").found)'), /north/);
  } finally { await s.close(); }
});

test("C1 source codes and depth guard, store rejection and failure-first truncation", async () => {
  const s = await session({ codemode: { maxOutputChars: 130, failureFirst: true, maxStoreValueChars: 8 } });
  try {
    const run = (code: string) => s.invoke("codemode", { code });
    const text = guidanceText();
    assert.equal(await run(""), text.prompt("codemode-answers", {}, "source_empty"));
    assert.equal(await run("// @options: {\"max_output_tokens\":-1}\n1"),
      text.prompt("codemode-answers", {}, "source_bad_tokens"));
    assert.match(await run('let v = "leaf"; for(let i=0;i<791;i++)v=[v]; store("key",v)'), /790/);
    assert.match(await run('store("key", "123456789")'), /8/);
    assert.match(await run('// @options: {"timeout_ms":1}\nwhile(true){}'),
      new RegExp(text.prompt("codemode-answers", {}, "timed_out").trim()));
    assert.equal((await run('// @options: {"max_output_tokens":2}\ntext("x".repeat(100))')).length, 8);
    const failed = await run('text("x".repeat(2000)); throw Error("marker")');
    assert(failed.length <= 130);
    assert.match(failed, /marker/);
    assert(!failed.startsWith("x"));
  } finally { await s.close(); }
});

// An invented opaque RGB square, encoded from scanlines with PNG chunk CRCs.
function png() {
  const word = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  function chunk(type: string, bytes: Buffer) {
    const data = Buffer.concat([Buffer.from(type), bytes]);
    return Buffer.concat([word(bytes.length), data, word(crc32(data))]);
  }
  const rgb = Buffer.alloc(32 * 97);
  for (let i = 0; i < rgb.length; i++) rgb[i] = i % 97 ? i * 7 % 256 : 0;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.concat([word(32), word(32), Buffer.from([8, 2, 0, 0, 0])])),
    chunk("IDAT", deflateSync(rgb)), chunk("IEND", Buffer.alloc(0))]);
}

test("Pi Images worker fits measured base64 and dimensions and cancels", async () => {
  const processor = createBundledPiImages({
    wasmPath: new URL(import.meta.resolve("@earendil-works/pi-images/pi-images.wasm")),
    workerPath: new URL("../../src/tools/images/worker.ts", import.meta.url),
  });
  const bytes = png();
  const limits = { maxWidth: 14, maxHeight: 15, maxBytes: 250 };
  const prepared = await processor.prepare(bytes, "image/png", limits);
  assert(prepared?.resized && prepared.data.length <= limits.maxBytes);
  assert.deepEqual(prepared.resized.from, { width: 32, height: 32 });
  assert(prepared.resized.to.width <= 14 && prepared.resized.to.height <= 15);
  assert.equal((await fitImage(bytes, "image/png", limits, createBundledPiImages())).kind, "fitted");
  const abort = new AbortController();
  const pending = processor.prepare(bytes, "image/png", limits, abort.signal);
  abort.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(processor.prepare(bytes, "image/png", limits, abort.signal), { name: "AbortError" });
});
