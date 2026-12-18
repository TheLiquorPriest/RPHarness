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
import { resolveShippedGuidanceDir } from "../../src/guidance/index.ts";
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

test("nested roots allow inner writes, skip deeper peers on outer layers, and enforce layer-prefixed walls and allowedTopDirs", async () => {
  const base = await mkdtemp(join(tmpdir(), "w4-nested-"));
  const userRoot = join(base, "files");
  const shippedRoot = join(userRoot, "defaults");
  const worldRoot = join(userRoot, "chats", "char-a");
  const chatRoot = join(worldRoot, "chat-1");
  const siblingChat = join(worldRoot, "chat-2");
  const otherCharChat = join(userRoot, "chats", "char-b", "chat-9");
  try {
    for (const dir of [
      join(shippedRoot),
      join(worldRoot, "agents"),
      join(chatRoot, "workspace"),
      join(siblingChat, "workspace"),
      join(otherCharChat, "workspace"),
    ]) {
      await mkdir(dir, { recursive: true });
    }
    await writeFile(join(userRoot, "global-note.md"), "user-global");
    await writeFile(join(userRoot, "RPE-global.yml"), "secret-config");
    await writeFile(join(shippedRoot, "TURN.md"), "shipped-turn");
    await writeFile(join(worldRoot, "agents", "author.md"), "world-author");
    await writeFile(join(worldRoot, "stray.md"), "world-stray");
    await writeFile(join(siblingChat, "workspace", "secret.md"), "sibling-secret");
    await writeFile(join(otherCharChat, "workspace", "other.md"), "other-char-secret");
    await writeFile(join(chatRoot, "workspace", "notes.md"), "chat-notes");

    const s = await session({
      files: {
        roots: { chat: chatRoot, world: worldRoot, user: userRoot, shipped: shippedRoot },
        unreached: ["user:chats/**", "user:defaults/**", "RPE-global.yml"],
        allowedTopDirs: { world: ["agents", "rules", "skills", "workflows"] },
      },
    });
    try {
      const find = async (glob?: string) => JSON.parse(await s.invoke("file_find", glob ? { glob } : {})) as {
        files: Array<{ path: string; layer: string }>;
      };
      const read = async (path: string, layer?: string) =>
        JSON.parse(await s.invoke("file_read", layer ? { path, layer } : { path }));
      const write = async (path: string, text: string, layer?: string) =>
        JSON.parse(await s.invoke("file_write", layer ? { path, text, layer } : { path, text }));

      // Inner chat write and outer user write outside peer roots both succeed.
      const wroteChat = await write("workspace/new.md", "hello-chat", "chat");
      assert.equal(wroteChat.layer, "chat");
      assert.equal((await read("workspace/new.md", "chat")).text, "hello-chat");

      const wroteUser = await write("notes/user-note.md", "hello-user", "user");
      assert.equal(wroteUser.layer, "user");
      assert.equal((await read("notes/user-note.md", "user")).text, "hello-user");

      // Outer user layer cannot write or read into deeper shipped/world/chat peer roots.
      assert.equal((await write("defaults/TURN.md", "tampered", "user")).code, "missing");
      assert.equal((await write("chats/char-a/chat-1/workspace/notes.md", "tampered", "user")).code, "missing");
      assert.equal((await read("defaults/TURN.md", "user")).code, "missing");
      assert.equal((await read("RPE-global.yml")).code, "missing");

      // World layer enforces allowedTopDirs: agents/author.md visible, sibling chat-2 and stray.md hidden.
      assert.equal((await read("agents/author.md", "world")).text, "world-author");
      assert.equal((await read("stray.md", "world")).code, "missing");
      assert.equal((await read("chat-2/workspace/secret.md", "world")).code, "missing");

      // file_find returns only authorized files across layers; never sibling chats, other chars, or user:defaults.
      const found = (await find()).files.map(f => `${f.layer}:${f.path}`).sort();
      assert.deepEqual(found, [
        "chat:workspace/new.md",
        "chat:workspace/notes.md",
        "shipped:TURN.md",
        "user:global-note.md",
        "user:notes/user-note.md",
        "world:agents/author.md",
      ]);
    } finally {
      await s.close();
    }

    // Identical roots must still be rejected.
    const dup = await session({ files: { roots: { chat: chatRoot, user: chatRoot } } });
    try {
      const res = JSON.parse(await dup.invoke("file_write", { path: "workspace/x.md", text: "nope", layer: "chat" }));
      assert.equal(res.code, "missing");
    } finally {
      await dup.close();
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("deferred MCP discovery, nested call and persistent Codemode store", async () => {
  const name = "mcp__atlas__locate";
  const tool = defineTool({ name, deferred: true, description: "locate an island", parameters: obj({ id: str() }),
    structuredOutputSchema: {}, async execute({ id }) { return result({ found: id }); } });
  const active = defineTool({ name: "world_query", description: "read the world tree at a point", parameters: obj({ at: str() }),
    structuredOutputSchema: {}, async execute({ at }) {
      if (at === "bad") return { isError: true, output: [{ type: "text", text: "Call it again without the question." }] };
      return result({ at });
    } });
  const guideDir = await mkdtemp(join(tmpdir(), "rph-guide-layer-"));
  try {
    await mkdir(join(guideDir, ".tools"), { recursive: true });
    await writeFile(join(guideDir, ".tools", "world_query.guide.md"), "---\ndescription: guide\n---\n# world_query guide\nUse at and depth.\n");
    const layeredText = guidanceText(guideDir);
    assert.match(layeredText.tool("world_query.guide"), /Use at and depth/);
    assert.ok(layeredText.tool("tool_search").length === 0);
    const layeredWithFallback = guidanceText(guideDir, undefined);
    assert.match(layeredWithFallback.tool("world_query.guide"), /Use at and depth/);

    const s = await session({ text: guidanceText(guideDir, resolveShippedGuidanceDir()), codemode: {} }, [{ name: "atlas", tools: [tool, active] }]);
    try {
      const run = (code: string) => s.invoke("codemode", { code });
      assert.match(await run('text((await searchTools("island"))[0].name)'), /mcp__atlas__locate/);
      const match = JSON.parse(await s.invoke("tool_search", { query: "island", schemas: true })).matches[0];
      assert.equal(match.name, name);
      assert.equal(match.inputSchema.properties.id.type, "string");

      const activeByWords = JSON.parse(await s.invoke("tool_search", { words: "world_query", schemas: true }));
      assert.equal(activeByWords.matches[0].name, "world_query");
      assert.equal(activeByWords.matches[0].inputSchema.properties.at.type, "string");

      const explicitGuide = JSON.parse(await s.invoke("tool_search", { guide: "world_query" }));
      assert.equal(explicitGuide.guide, "world_query");
      assert.match(explicitGuide.text, /Use at and depth/);
      assert.equal(explicitGuide.tool.name, "world_query");

      const implicitGuide = JSON.parse(await s.invoke("tool_search", { query: "world_query guide" }));
      assert.equal(implicitGuide.guide, "world_query");
      assert.match(implicitGuide.text, /Use at and depth/);

      const nestedErr = await run('return await tools.world_query({ at: "bad" })');
      assert.match(nestedErr, /Call it again without the question/);

      assert.match(await run('store("saved", await tools.mcp__atlas__locate({id:"north"})); text(load("saved"))'), /north/);
      assert.match(await run('text(load("saved").found)'), /north/);
    } finally { await s.close(); }
  } finally {
    await rm(guideDir, { recursive: true, force: true });
  }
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
