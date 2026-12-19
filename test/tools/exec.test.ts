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
  const roots = { shipped: join(base, "shipped"), global: join(base, "global"),
    workspace: join(base, "workspace"), session: join(base, "session") };
  const s = await session({ files: { roots, unreached: ["never/**", p => p === "other"] } });
  try {
    for (const [name, root] of Object.entries(roots)) {
      await mkdir(root);
      await writeFile(join(root, "note"), name);
    }
    await mkdir(join(roots.session, "never"));
    await writeFile(join(roots.session, "never", "held"), "unseen");
    await writeFile(join(roots.global, "other"), "unseen");
    await symlink(roots.shipped, join(roots.session, "alias"));
    const read = async (path: string) => JSON.parse(await s.invoke("file_read", { path }));
    const first = await read("note");
    assert.equal(first.text, "session");
    assert.match(first.digest, /^[0-9a-f]{64}$/);
    const write = (path: string, more = {}) => s.invoke("file_write", { path, text: "new", ...more }).then(JSON.parse);
    assert.equal((await write("note", { layer: "shipped" })).code, "read_only");
    for (const path of ["never/held", "never/absent", "other", "../global/note", "/outside", "alias/note"]) {
      assert.deepEqual(await read(path), { code: "missing" });
      assert.deepEqual(await write(path), { code: "missing" });
    }
    assert.equal(await readFile(join(roots.shipped, "note"), "utf8"), "shipped");
    assert.deepEqual(JSON.parse(await s.invoke("file_find", {})).files, [{ path: "note", layer: "session" }]);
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
    for (const lower of ["workspace", "global", "shipped"]) {
      await rm(join(roots[(await read("note")).layer as keyof typeof roots], "note"));
      assert.equal((await read("note")).layer, lower);
    }
    assert.equal((await write("folder/leaf")).digest, (await read("folder/leaf")).digest);
  } finally { await s.close(); await rm(base, { recursive: true }); }
});

test("nested roots allow inner writes, skip deeper peers on outer layers, and enforce layer-prefixed walls and allowedTopDirs", async () => {
  const base = await mkdtemp(join(tmpdir(), "w4-nested-"));
  const globalRoot = join(base, "files");
  const shippedRoot = join(globalRoot, "defaults");
  const workspaceRoot = join(globalRoot, "projects", "project-a");
  const sessionRoot = join(workspaceRoot, "session-1");
  const reviewRoot = join(base, "review");
  const siblingSession = join(workspaceRoot, "session-2");
  const otherSession = join(globalRoot, "projects", "project-b", "session-9");
  try {
    for (const dir of [
      shippedRoot,
      reviewRoot,
      join(workspaceRoot, "agents"),
      join(sessionRoot, "workspace"),
      join(siblingSession, "workspace"),
      join(otherSession, "workspace"),
    ]) {
      await mkdir(dir, { recursive: true });
    }
    await writeFile(join(globalRoot, "global-note.md"), "global-root");
    await writeFile(join(globalRoot, "private.yml"), "secret-config");
    await writeFile(join(shippedRoot, "TURN.md"), "shipped-turn");
    await writeFile(join(workspaceRoot, "agents", "author.md"), "workspace-author");
    await writeFile(join(workspaceRoot, "stray.md"), "workspace-stray");
    await writeFile(join(siblingSession, "workspace", "secret.md"), "sibling-secret");
    await writeFile(join(otherSession, "workspace", "other.md"), "other-project-secret");
    await writeFile(join(sessionRoot, "workspace", "notes.md"), "session-notes");

    const s = await session({
      files: {
        roots: { session: sessionRoot, workspace: workspaceRoot, global: globalRoot, shipped: shippedRoot, review: reviewRoot },
        unreached: ["global:projects/**", "global:defaults/**", "private.yml", "session/workspace/locked/**"],
        allowedTopDirs: { workspace: ["agents", "rules", "skills", "workflows"], review: ["notes"] },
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

      // Inner session write and outer global write outside peer roots both succeed.
      const wroteSession = await write("workspace/new.md", "hello-session", "session");
      assert.equal(wroteSession.layer, "session");
      assert.equal((await read("workspace/new.md", "session")).text, "hello-session");
      assert.equal((await write("workspace/locked/file", "hidden", "session")).code, "missing");

      const wroteGlobal = await write("notes/global-note.md", "hello-global", "global");
      assert.equal(wroteGlobal.layer, "global");
      assert.equal((await read("notes/global-note.md", "global")).text, "hello-global");
      assert.equal((await write("notes/draft.md", "new", "review")).layer, "review");
      assert.equal((await read("notes/draft.md", "review")).text, "new");
      assert.equal((await write("stray.md", "private", "review")).code, "missing");

      // Outer global layer cannot write or read into deeper shipped/workspace/session peer roots.
      assert.equal((await write("defaults/TURN.md", "tampered", "global")).code, "missing");
      assert.equal((await write("projects/project-a/session-1/workspace/notes.md", "tampered", "global")).code, "missing");
      assert.equal((await read("defaults/TURN.md", "global")).code, "missing");
      assert.equal((await read("private.yml")).code, "missing");

      // Workspace layer enforces allowedTopDirs: agents/author.md visible, sibling session-2 and stray.md hidden.
      assert.equal((await read("agents/author.md", "workspace")).text, "workspace-author");
      assert.equal((await read("stray.md", "workspace")).code, "missing");
      assert.equal((await read("session-2/workspace/secret.md", "workspace")).code, "missing");

      // The merged listing excludes other sessions and projects.
      const found = (await find()).files.map(f => `${f.layer}:${f.path}`).sort();
      assert.deepEqual(found, [
        "global:global-note.md",
        "global:notes/global-note.md",
        "review:notes/draft.md",
        "session:workspace/new.md",
        "session:workspace/notes.md",
        "shipped:TURN.md",
        "workspace:agents/author.md",
      ]);
    } finally {
      await s.close();
    }

    // Identical roots must still be rejected.
    const dup = await session({ files: { roots: { session: sessionRoot, global: sessionRoot } } });
    try {
      const res = JSON.parse(await dup.invoke("file_write", { path: "workspace/x.md", text: "nope", layer: "session" }));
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
