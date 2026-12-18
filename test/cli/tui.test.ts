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
import { paint } from "../../src/cli/tui/render.ts";

test("BridgeTerminal paints immediately, edits, scrolls, resizes and switches live sessions", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "w6-tui-"));
  const reply = "Lanterns lit. " + "A long road through the hills. ".repeat(60) + "The end.";
  const daemon = await createRphDaemon({ dataDir, faux: [reply] });
  try {
    const catalog = await connectRphDaemon({ url: daemon.url, compression: nodeCompression });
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
    const tui = runRphTui({ ...bridge, catalog, onExit: code => exits.push(code) });
    const elapsed = performance.now() - started;
    try {
      console.log("BridgeTerminal first paint", elapsed.toFixed(2), "ms");
      assert(elapsed < 50);
      assert.match(frame, /RPH.*connecting/);
      await tui.ready;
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
          content: [{ type: "toolCall", id: "call_tui_1", name: "chronicle_lookup", arguments: { query: "north pier" } }],
        }],
      },
      {
        id: 11,
        conversationId: 1,
        kind: "pi.tool-result",
        model: [{
          role: "toolResult",
          toolCallId: "call_tui_1",
          toolName: "chronicle_lookup",
          isError: false,
          timestamp: Date.UTC(2026, 6, 4, 15, 30, 2),
          content: [{ type: "text", text: "Chronicle #412 matched." }],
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
    assert.ok(plain.includes("Looked up chronicle: north pier · Completed"), plain);
    assert.ok(plain.includes("Chronicle #412 matched."), plain);
    assert.ok(!plain.includes("Interrupted"), "Completed tool call must never print Interrupted: " + plain);
    assert.equal(plain.split("Completed").length - 1, 1, "Paired tool result must not render a duplicate Completed row");
  } finally {
    bridge.close();
  }
});
