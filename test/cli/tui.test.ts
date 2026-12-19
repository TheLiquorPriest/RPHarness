// PLAN §4.3. Invented messages on a live Pi worker with real Chord terminal
// frames. Separate first paint from the network and worker round trip.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { BridgeTerminal } from "@earendil-works/chord/tui";
import { nodeCompression } from "@earendil-works/chord/compression";
import { connectRphDaemon } from "rp-harness/client";
import { createRphDaemon } from "../../src/daemon/index.ts";
import { createTtyBridge } from "../../src/cli/tui/tty.ts";
import { runRphTui } from "../../src/cli/tui/index.ts";
import { until } from "../core/session.ts";
import { paint } from "../../src/cli/tui/render.ts";

test("BridgeTerminal paints immediately, edits, scrolls, resizes and switches live sessions", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "w6-tui-"));
  const reply = "Lanterns lit. " + "A long road through the hills. ".repeat(60) + "The end.";
  const daemon = await createRphDaemon({ dataDir, faux: [reply] });
  try {
    const catalog = await connectRphDaemon({ url: daemon.url, compression: nodeCompression });
    const actor = await catalog.createSession({ kind: "actor" });
    const input = new PassThrough();
    const output = Object.assign(new PassThrough(), { rows: 12, columns: 80 });
    let frame = "", frames = 0;
    output.on("data", bytes => { frame = bytes.toString(); frames++; });
    function until(match: string) {
      if (frame.includes(match)) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          output.off("data", read);
          reject(Error("Missing " + match + " in " + frame));
        }, 3000);
        function read() {
          if (!frame.includes(match)) return;
          output.off("data", read);
          clearTimeout(timer);
          resolve();
        }
        output.on("data", read);
      });
    }
    const exits: number[] = [];
    const started = performance.now();
    const bridge = createTtyBridge(input, output);
    assert(bridge.terminal instanceof BridgeTerminal);
    const tui = runRphTui({ ...bridge, catalog, sessionId: actor.id, onExit: code => exits.push(code) });
    const elapsed = performance.now() - started;
    try {
      console.log("BridgeTerminal first paint", elapsed.toFixed(2), "ms");
      assert(elapsed < 50);
      assert.match(frame, /RPH.*connecting/);
      await tui.ready;
      assert.match(frame, /Actor Session/);
      const id = catalog.getSnapshot().sessions[0].id;
      assert.match(frame, /ready/);
      // Passive TUI open uses Read Plane (0 workers spawned until first send).
      assert.deepEqual(daemon.status().workers, {});
      input.write("Duskx\x7f\r");
      await until("The end.");
      input.write("\x1b[5~\x1b[5~\x1b[5~\x1b[5~");
      await until("Lanterns lit");
      assert.match(frame, /You  Dusk\x1b/);
      output.columns = 54;
      output.rows = 18;
      output.emit("resize");
      assert.match(frame, /\x1b\[18;3H/);
      const switched = new Promise<void>(resolve => {
        const off = catalog.subscribe(() => {
          if (catalog.getSnapshot().sessions.length === 2) { off(); resolve(); }
        });
      });
      input.write("/new\r");
      await switched;
      const second = catalog.getSnapshot().sessions.find(row => row.id !== id)!;
      assert.ok(second.id);
      await until("Session · ");
      assert(!frame.includes("Lanterns"));
      assert(!frame.includes(second.id.slice(0, 8)));
      input.write("/use " + id + "\r");
      await until("The end.");
      input.write("/quit\r");
      assert.equal(await tui.done, 0);
      assert.deepEqual(exits, [0]);
      assert(frame.endsWith("\x1b[?1049l"));
      const before = frames;
      input.write("later\r");
      output.emit("resize");
      bridge.theme.set({ ...bridge.theme.theme });
      assert.equal(frames, before);
    } finally {
      await tui.close();
      bridge.close();
      assert.equal(input.listenerCount("data"), 0);
      assert.equal(output.listenerCount("resize"), 0);
      await catalog.close();
    }
  } finally { await daemon.close(); await rm(dataDir, { recursive: true, force: true }); }
});

test("rph tui pairs settled completed tool calls with their results without printing Interrupted", () => {
  const input = new PassThrough();
  const output = Object.assign(new PassThrough(), { rows: 16, columns: 96 });
  let frame = "";
  output.on("data", bytes => { frame = bytes.toString(); });
  const bridge = createTtyBridge(input, output);
  try {
    const entries = [
      {
        id: 10,
        conversationId: 1,
        kind: "pi.assistant",
        model: [{
          role: "assistant",
          provider: "anthropic",
          model: "claude-sonnet-4-5",
          stopReason: "toolUse",
          timestamp: Date.UTC(2026, 6, 4, 15, 30, 0),
          content: [{ type: "toolCall", id: "call_tui_1", name: "rph.search_files", arguments: { query: "north pier" } }],
        }],
      },
      {
        id: 11,
        conversationId: 1,
        kind: "pi.tool-result",
        model: [{
          role: "toolResult",
          toolCallId: "call_tui_1",
          toolName: "rph.search_files",
          isError: false,
          timestamp: Date.UTC(2026, 6, 4, 15, 30, 2),
          content: [{ type: "text", text: "Found a match in notes.md." }],
        }],
      },
    ];
    const mockClient = {
      getSnapshot: () => ({
        id: "sess-tui-1",
        pid: 0,
        status: "live",
        view: { conversation: { id: 1 }, entries, docs: {} },
        taskGraph: { tasks: {} },
        actors: [{ id: "actor-sol", name: "Archivist Sol", conversationId: 1, standing: false }],
        rooms: [],
        pendingApprovals: [],
        pendingQuestions: [],
        contextInventory: { items: [], tokens: 120, capacity: 200_000 },
      }),
      transcript: {
        getSnapshot: () => ({ items: entries.map(entry => ({ kind: "entry", entry })) }),
      },
    } as never;

    paint({
      terminal: bridge.terminal,
      theme: bridge.theme,
      client: mockClient,
      title: "Harbor Watch",
      notice: "",
      offset: 0,
      input: [],
      cursor: 0,
    });
    const plain = frame.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, " ").replace(/\s+/g, " ");
    assert.ok(plain.includes("Searched files: north pier · Completed"), plain);
    assert.ok(plain.includes("Found a match in notes.md."), plain);
    assert.ok(!plain.includes("Interrupted"), "Completed tool call must never print Interrupted: " + plain);
    assert.equal(plain.split("Completed").length - 1, 1, "Paired tool result must not render a duplicate Completed row");
  } finally {
    bridge.close();
  }
});

test("the terminal formats only the visible rows of a large context inventory", () => {
  const output = Object.assign(new PassThrough(), { rows: 10, columns: 80 });
  let frame = "";
  output.on("data", bytes => { frame = bytes.toString(); });
  const bridge = createTtyBridge(new PassThrough(), output);
  const reads: number[] = [];
  try {
    const list = { length: 2600, at(i: number) { reads.push(i); return "Context entry " + i; } };
    paint({ ...bridge, list, title: "History", input: [], cursor: 0, notice: "", offset: 2600 });
    assert.deepEqual(reads, [2593, 2594, 2595, 2596, 2597, 2598, 2599]);
    assert.match(frame, /Context entry 2599/);
  } finally { bridge.close(); }
});

// An invented editorial room exercises the actual worker-free Chord queries.
test("terminal switches participants, rooms and rehearsal branches without opening an idle worker", async t => {
  const dataDir = await mkdtemp(join(tmpdir(), "terminal-rooms-"));
  const daemon = await createRphDaemon({ dataDir, faux: [{ thinking: "Weigh the evidence", text: "Draft saved." }] });
  const catalog = await connectRphDaemon({ url: daemon.url });
  const input = new PassThrough();
  const output = Object.assign(new PassThrough(), { rows: 30, columns: 100 });
  let frame = "";
  output.on("data", bytes => { frame = bytes.toString().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, " "); });
  const bridge = createTtyBridge(input, output);
  t.after(async () => {
    bridge.close();
    await catalog.close();
    await daemon.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const { id } = await catalog.createSession({ title: "Studio notes" });
  const session = await catalog.openSession(id);
  await session.ensureActor({ id: "lead", name: "Editor" });
  await session.registerSeat({ id: "guest", kind: "external", name: "Outside Reader" });
  await session.submit({ text: "Record the draft." });
  await until(async () => session.getSnapshot().view.entries.some(e => e.kind === "pi.assistant"));
  for (const archetype of ["public", "backstage"] as const) {
    const channel = archetype === "public" ? "desk" : "notes";
    await session.createChannel({ id: channel, archetype, members: channel === "desk" ? ["lead", "guest"] : ["lead"] });
    const room = await session.openRoom(channel);
    await room.postMessage({ actorId: "lead", text: channel === "desk" ? "Public copy" : "Unpublished copy", wake: false });
    await room.close();
  }
  await session.close();
  await daemon.stopSession(id);
  const observed = new Set<string>();
  const off = catalog.subscribe(() => {
    for (const worker of Object.values(catalog.getSnapshot().workers)) observed.add(worker.status);
  });
  const tui = runRphTui({ ...bridge, catalog, sessionId: id, onExit: code => assert.equal(code, 0) });
  async function command(text: string, expected: string) {
    input.write(text + "\r");
    try { await until(async () => frame.includes(expected)); }
    catch { assert.fail("Missing " + expected + " in " + frame); }
  }
  try {
    await tui.ready;
    assert.match(frame, /\[Thinking\]/);
    assert.doesNotMatch(frame, /Weigh the evidence/);
    await command("/thinking", "Weigh the evidence");
    await command("/thinking", "[Thinking] collapsed");
    assert.doesNotMatch(frame, /Weigh the evidence/);
    await command("/context", "Context window");
    assert.match(frame, /Record the draft/);
    await command("/seat", "External (ACP)");
    await command("/seat Editor", "Unpublished copy");
    await command("/room", "Backstage");
    await command("/room notes", "View as: Editor · Notes");
    assert.doesNotMatch(frame, /Public copy/);
    await command("/seat Outside Reader", "View as: Outside Reader");
    assert.match(frame, /Public copy/);
    assert.doesNotMatch(frame, /Unpublished|Backstage|Record the draft/);
    await command("/context", "no model context");
    assert.doesNotMatch(frame, /Record the draft/);
    input.write("\x1b");
    input.write("\x1b");
    await command("/fork", "Rehearsal  ·  Rehearsal: Studio notes");
    await command("/fork list", "Branches");
    assert.match(frame, /2\. Studio notes/);
    await command("/fork 2", "Draft saved.");
    assert.match(frame, /Live  ·  Studio notes/);
    assert.ok(!observed.has("starting") && !observed.has("running"), JSON.stringify([...observed]));
    assert.equal((await (await fetch(daemon.url + "/api/v2/health")).json()).activeWorkers, 0);
  } finally { off(); await tui.close(); }
});
