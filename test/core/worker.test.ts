// PLAN §§2–4. A live Chord client follows an invented multi-actor session
// through the public default worker, including a private knot excluding lead.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createHost, webSocketLink, type Principal } from "@earendil-works/chord";
import { nodeCompression } from "@earendil-works/chord/compression";
import { CatalogContract, RoomContract, SessionContract } from "rp-harness/contracts";
import { createRphDaemon } from "../../src/daemon/index.ts";
import { ctx, until } from "./session.ts";

test("the worker follows actors, scoped rooms and inventory and excises the addressed actor only", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "actor-worker-"));
  try {
    await mkdir(join(dataDir, "guidance"));
    await writeFile(join(dataDir, "guidance/config.yml"), "compaction:\n  keepRecentTokens: 1\n");
    const daemon = await createRphDaemon({ dataDir, faux: true });
    const client = createHost<Principal>({ compression: nodeCompression, onError: console.error });
    try {
      await client.load([], ctx);
      client.connect(webSocketLink(new WebSocket(daemon.wsUrl)), { principal: { kind: "server" } }, ctx);
      const catalog = await client.get(CatalogContract, {}, ctx);
      const { id } = await catalog.createSession({ kind: "session" }, ctx);
      const session = await client.get(SessionContract, { id }, ctx);
      const room = await client.get(RoomContract, { id, roomId: "play/field" }, ctx);
      const knot = await client.get(RoomContract, { id, roomId: "play/field/bard+guard" }, ctx);
      for (const actorId of ["lead", "guard", "bard"]) await room.addMember({ actorId }, ctx);
      for (const actorId of ["guard", "bard"]) await knot.addMember({ actorId }, ctx);
      await until(async () => session.actors.value.length === 3 && session.rooms.value.length === 1);
      assert.equal(session.rooms.value[0].id, "play/field");
      assert.equal(knot.room.value.members.length, 0);
      const { conversationId } = session.actors.value.find(a => a.id === "bard")!;
      await room.postMessage({ actorId: "lead", text: "old line" }, ctx);
      const [heard] = (await session.entries({ conversationId }, ctx)).items;
      assert.equal(heard.kind, "rph.room.speech");
      assert.match(JSON.stringify(heard.model), /old line/);
      const op = { actorId: "bard", entryIds: [heard.id], replacement: "new line" };
      assert.equal(await session.excise({ ...op, conversationId: session.view.value.conversation.id }, ctx), false);
      assert.ok(await session.excise({ ...op, conversationId }, ctx));
      const [edited] = (await session.entries({ conversationId }, ctx)).items;
      assert.equal(edited.edits?.[0].target, heard.id);
      assert.equal(edited.edits?.[0].action, "replace");
      await session.configure({ thinkingLevel: "low" }, ctx);
      await session.submit({ text: "open" }, ctx);
      await until(async () =>
        session.view.value.entries.some(entry => entry.kind === "pi.assistant")
        && session.contextInventory.value.items.length >= 2);
      assert.ok(session.contextInventory.value.tokens! > 0);
      assert.equal(session.view.value.docs["pi.agent"].thinkingLevel, "low");
      assert.doesNotMatch(JSON.stringify(session.view.value.entries), /old line|new line/);
      await session.compact({}, ctx);
      await until(async () => session.view.value.entries.some(entry => entry.kind === "pi.compaction"));
      assert.doesNotMatch(JSON.stringify(session.view.value.entries), /conversation history before this point/);
      knot.release();
      room.release();
      session.release();
      catalog.release();
    } finally { await client.close(ctx); await daemon.close(); }
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});
