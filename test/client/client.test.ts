// PLAN §4. Invented sessions over real Chord links, with Pi's faux provider only.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createHost, webSocketLink, type Host, type Principal } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import type { InboxState, LiveState } from "@earendil-works/pi-durable";
import { createCatalogClient, createTranscriptHandle, SessionContract, type CatalogClient } from "rp-harness/client";
import { connectRphDaemon } from "rp-harness/sdk";
import { createRphDaemon } from "../../src/daemon/index.ts";

async function withDaemon(run: (url: string) => Promise<void>, faux: true | string[] = true) {
  const dataDir = await mkdtemp(join(tmpdir(), "w5-client-"));
  try {
    const daemon = await createRphDaemon({ dataDir, faux });
    try { await run(daemon.url); } finally { await daemon.close(); }
  } finally { await rm(dataDir, { recursive: true, force: true }); }
}

function until<T>(store: { subscribe(fn: () => void): () => void; getSnapshot(): T },
  check: (value: T) => boolean) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error("No update for " + check));
    }, 8000);
    function listen() {
      if (check(store.getSnapshot())) {
        unsubscribe();
        clearTimeout(timer);
        resolve();
      }
    }
    const unsubscribe = store.subscribe(listen);
    listen();
  });
}

async function open(client: CatalogClient) {
  const { id } = await client.createSession({ title: "The crossing" });
  await until(client, s => s.sessions.some(row => row.id === id));
  return client.openSession(id);
}

test("catalog follows edits, archival and deletion without refreshing", () => withDaemon(async url => {
  const catalog = await connectRphDaemon({ url: url + "/chord/" });
  try {
    const first = await catalog.createSession({ title: "The quay" });
    await until(catalog, s => s.ready && s.sessions[0]?.id === first.id);
    assert.deepEqual(await catalog.listSessions({}), [first]);
    await catalog.updateSession({ id: first.id, title: "The hill" });
    await until(catalog, s => s.sessions[0]?.title === "The hill");
    await catalog.archiveSession({ id: first.id });
    await until(catalog, s => !s.sessions.length);
    assert.equal((await catalog.listSessions({ archived: true }))[0].id, first.id);
    assert.equal(await catalog.deleteSession({ id: first.id }), true);
    assert.equal(await catalog.getSession({ id: first.id }), null);
  } finally { await catalog.close(); }
}));

test("a fork gets only Chord view and context deltas and releasing it leaves the root live", () =>
  withDaemon(async url => {
    const host = createHost<Principal>({ onError: console.error });
    await host.load([], ctx);
    host.connect(webSocketLink(new WebSocket(url.replace("http", "ws") + "/chord")), { principal: { kind: "server" } }, ctx);
    let reads = 0;
    // Count at the RPC boundary, including internal calls from the transcript loader.
    const instrumented: Host = Object.create(host, {
      get: { value: async (...args: Parameters<Host["get"]>) => {
        const ref = await host.get(...args);
        if (args[0] !== SessionContract) return ref;
        const session = ref as unknown as import("@earendil-works/chord").Reference<typeof SessionContract>;
        return Object.create(session, { entries: { value: (...params: Parameters<typeof session.entries>) => {
          reads++;
          return session.entries(...params);
        } } });
      } },
    });
    const catalog = await createCatalogClient(instrumented);
    try {
      const root = await open(catalog);
      await root.submit({ text: "Red" });
      await until(root, s => s.view.entries.at(-1)?.kind === "pi.assistant");
      const { conversationId } = await root.fork({ entryId: root.getSnapshot().view.entries.at(-1)!.id });
      const child = await root.openChild(conversationId);
      const original = root.getSnapshot().view;
      await child.configure({ thinkingLevel: "low" });
      await until(child, s => s.view.docs["pi.agent"]?.thinkingLevel === "low");
      const receipt = await child.submit({ text: "Blue" });
      assert.equal(receipt.conversationId, conversationId);
      await until(child, s => s.view.entries.at(-1)?.kind === "pi.assistant"
        && JSON.stringify(s.view.entries.at(-1)?.model).includes("Blue")
        && s.contextInventory.items.length > original.entries.length);
      assert.match(JSON.stringify(child.transcript.getSnapshot().items.at(-1)), /Blue/);
      assert.equal(root.getSnapshot().view, original);
      assert.equal(reads, 0);
      assert.ok((await child.entries({ limit: 1 })).items.length);
      assert.equal(reads, 1);
      const room = await root.openRoom("bank");
      await room.addMember({ actorId: "lead" });
      await room.addMember({ actorId: "keeper" });
      await until(child, s => s.rooms.length === 1 && s.actors.some(a => a.id === "keeper"));
      await room.postMessage({ actorId: "lead", text: "The ford" });
      await until(room, s => s.room.messageCount === 1);
      assert.equal((await room.listMessages())[0].text, "The ford");
      await room.close();
      await child.close();
      await assert.rejects(child.submit({ text: "Closed" }));
      await root.submit({ text: "Amber" });
      await until(root, s => JSON.stringify(s.view.entries.at(-1)?.model).includes("Amber"));
      assert.doesNotMatch(JSON.stringify(child.getSnapshot().view), /Amber/);
    } finally { await catalog.close(); await host.close(ctx); }
  }));

test("Pi coalesces earlier and gap reads on the session's persisted entry pages", () => withDaemon(async url => {
  const catalog = await connectRphDaemon({ url });
  try {
    const session = await open(catalog);
    for (const text of ["Hills", "Trees", "Mist"]) {
      const last = session.getSnapshot().view.entries.at(-1)?.id ?? 0;
      await session.submit({ text });
      await until(session, s => s.view.entries.at(-1)?.kind === "pi.assistant" && s.view.entries.at(-1)!.id > last);
    }
    const view = session.getSnapshot().view;
    const entries = view.entries;
    let reads = 0, updates = 0;
    const initial = { ...view, before: entries[1].id, entries: entries.slice(2, 4) };
    const handle = createTranscriptHandle((query, limit) => {
      reads++;
      return session.entries({ ...query, limit, conversationId: view.conversation.id });
    }, initial);
    handle.subscribe(() => updates++);
    handle.merge(initial);
    assert.equal(updates, 0);
    assert.equal(handle.getSnapshot().items[0].kind, "earlier");
    await Promise.all([handle.loadEarlier(), handle.loadEarlier()]);
    handle.merge({ ...view, before: entries.at(-2)!.id, entries: entries.slice(-1) });
    const gap = handle.getSnapshot().items.find(item => item.kind === "gap");
    assert.ok(gap);
    await Promise.all([handle.fillGap(gap), handle.fillGap(gap)]);
    assert.deepEqual(handle.getSnapshot().items, entries.map(entry => ({ kind: "entry", entry })));
    assert.equal(reads, 2);
    assert.equal(updates, 3);
  } finally { await catalog.close(); }
}));

test("a streaming reply permits exact withdrawal of both steer and follow-up", () => withDaemon(async url => {
  const catalog = await connectRphDaemon({ url });
  try {
    const session = await open(catalog);
    const { conversationId } = await session.submit({ text: "Start" });
    await until(session, s => !!(s.view.docs["pi.live"] as LiveState)?.generation?.message);
    for (const whenBusy of ["steer", "followUp"] as const) {
      const { id } = await session.submit({ text: "Withdraw " + whenBusy, whenBusy });
      await until(session, s => (s.view.docs["pi.inbox"] as InboxState)?.items.some(i => i.id === id && i.mode === whenBusy));
      assert.equal(await session.abort({ conversationId, submissionId: id }), true);
      await until(session, s => !(s.view.docs["pi.inbox"] as InboxState)?.items.some(i => i.id === id));
    }
    await session.abort({});
    await until(session, s => !(s.view.docs["pi.live"] as LiveState)?.run);
    assert.doesNotMatch(JSON.stringify(session.getSnapshot().view.entries), /Withdraw/);
  } finally { await catalog.close(); }
}, ["Across the green water. ".repeat(1300)]));

test("foreground wake skips backoff, hides short drops and releases all browser listeners", () => withDaemon(async url => {
  class Events extends EventTarget {
    hidden = true;
    listeners = new Set<string>();
    override addEventListener(type: string, fn: EventListenerOrEventListenerObject | null) {
      this.listeners.add(type);
      super.addEventListener(type, fn);
    }
    override removeEventListener(type: string, fn: EventListenerOrEventListenerObject | null) {
      this.listeners.delete(type);
      super.removeEventListener(type, fn);
    }
  }
  const doc = new Events(), win = new Events();
  const globals = Object.getOwnPropertyDescriptors(globalThis);
  Object.defineProperties(globalThis, {
    document: { configurable: true, value: doc }, window: { configurable: true, value: win },
  });
  let attempts = 0;
  let offline = false;
  let socket: WebSocket;
  try {
    const client = await connectRphDaemon({ openLink() {
      attempts++;
      if (offline) throw new Error("offline");
      socket = new WebSocket(url.replace("http", "ws") + "/chord");
      return webSocketLink(socket);
    } });
    try {
      const session = await open(client);
      const dropped = new Promise<void>(resolve => socket!.addEventListener("close", () => resolve()));
      offline = true;
      socket!.close();
      await dropped;
      await new Promise(r => setTimeout(r, 0));
      assert.equal(client.getSnapshot().ready, true);
      assert.equal(session.getSnapshot().status, "live");
      doc.dispatchEvent(new Event("visibilitychange"));
      assert.equal(attempts, 1);
      doc.hidden = false;
      doc.dispatchEvent(new Event("visibilitychange"));
      win.dispatchEvent(new Event("pageshow"));
      assert.equal(attempts, 3);
      await until(client, s => s.status === "disconnected" && !s.ready);
      await until(session, s => s.status === "disconnected");
      offline = false;
      const count = attempts;
      win.dispatchEvent(new Event("online"));
      win.dispatchEvent(new Event("pageshow"));
      assert.equal(attempts, count + 1);
      await until(session, s => s.status === "live");
      await until(client, s => s.ready);
    } finally { await client.close(); }
    assert.equal(doc.listeners.size + win.listeners.size, 0);
  } finally {
    for (const key of ["window", "document"]) {
      if (globals[key]) Object.defineProperty(globalThis, key, globals[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}));

test("a dropped socket rebinds existing sessions and children without replaying input", () => withDaemon(async url => {
  const sockets: WebSocket[] = [];
  class TrackedSocket extends WebSocket {
    constructor(address: string | URL) { super(address); sockets.push(this); }
  }
  const client = await connectRphDaemon({ url, webSocket: TrackedSocket });
  try {
    const session = await open(client);
    await session.submit({ text: "Before" });
    await until(session, s => s.view.entries.at(-1)?.kind === "pi.assistant");
    const branch = await session.fork({ entryId: session.getSnapshot().view.entries.at(-1)!.id });
    const child = await session.openChild(branch.conversationId);
    sockets[0].close();
    await until(session, s => s.status === "disconnected");
    await until(client, s => s.status === "live");
    await until(child, s => s.status === "live");
    await child.submit({ text: "After" });
    await until(child, s => JSON.stringify(s.view.entries.at(-1)?.model).includes("After"));
    assert.equal(session.transcript.getSnapshot().items.filter(i => i.kind === "entry" && i.entry.kind === "pi.user").length, 1);
    assert.equal(sockets.length, 2);
  } finally { await client.close(); }
}));
