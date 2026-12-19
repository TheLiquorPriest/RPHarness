// CONTRACT-SPEC §3.2. Invented entries on real Pi Durable forks and tool rounds.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import type { Conversation, EntryId, EntryRecord, JsonObject } from "@earendil-works/pi-durable";
import { buildContextInventory, buildFullContextInventory, readFullAncestryEntries, windowOp } from "../../src/context/index.ts";
import { createListWindow } from "../../src/daemon/workers/session-helpers.ts";
import { createRphToolsExtensions, createWindowTool } from "../../src/tools/window/tools.ts";
import { seat } from "../core/session.ts";
import { call, ctx, done, output, session } from "../tools/session.ts";

function append(conversation: Conversation, prefix: string, count: number) {
  return conversation.commit(async tx => {
    const ids: EntryId[] = [];
    for (let i = 1; i <= count; i++) {
      const entry = await tx.appendEntry(conversation.id, { kind: "test.line",
        model: [{ role: "user", content: prefix + i, timestamp: i }] });
      ids.push(entry.id);
    }
    return ids;
  }, ctx);
}

test("list and restore span multiple pages on the visible fork only, including the first and third sources", async () => {
  const s = await session();
  try {
    const parent = await append(s.root, "base-", 67);
    const branch = await s.root.fork(parent.at(-1)!, { ownership: { kind: "ownerless" } }, ctx);
    const [later] = await append(s.root, "other-", 1);
    const child = await append(branch, "branch-", 76);
    const history = () => readFullAncestryEntries(branch, ctx);
    assert.deepEqual((await history()).map(e => e.id), [...parent, ...child]);
    const run = async (args: JsonObject) => {
      s.faux.setResponses([call("window", args), done]);
      const record = await (await branch.submit({ type: "input", content: "check" }, ctx)).wait(ctx);
      assert.equal(record.status, "done");
      return JSON.parse(await output(branch, "window"));
    };
    const ids = [parent[0], parent[2]];
    await run({ action: "let_go", entryIds: ids });
    const listed = await run({ action: "list" });
    assert.equal(listed.entries[0].entryId, ids[0]);
    assert.equal(listed.entries[2].entryId, ids[1]);
    assert.equal(listed.entries[2].omitted, true);
    assert.equal(listed.entries[2].tokens, 0);
    assert.equal(listed.entries.at(-1).kind, "tool_call");
    assert.ok(!listed.entries.some((e: { entryId: number }) => e.entryId === later));
    assert.deepEqual((await run({ bring_back: ids })).restored, ids);
    assert.deepEqual(await run({ action: "bring_back", entryIds: [...ids, ids[1]] }),
      { ok: true, alreadyInContext: true, action: "bring_back", restored: [], alreadyCarried: ids });
    const before = await history();
    assert.equal(await windowOp(branch, { action: "bring_back", entryIds: ids }, ctx), true);
    assert.deepEqual(await history(), before);
    assert.equal((await branch.context(ctx)).messages.filter(m => m.content === "base-3").length, 1);
    await assert.rejects(windowOp(branch, { action: "bring_back", entryIds: [later] }, ctx), /entry_missing/);
    assert.equal((await readFullAncestryEntries(s.root, ctx)).length, parent.length + 1);
  } finally { await s.close(); }
});

test("a worker's 50-entry observer cannot hide a SQLite source, pointer or restoration across handoff", async () => {
  const s = await seat({ extensions: createRphToolsExtensions({
    harness: () => s.harness, windowOp, listWindow: createListWindow(() => s.models, () => s.harness),
  }) });
  try {
    const ids = await append(s.root, "record-", 78);
    const entryIds = [ids[2]];
    await windowOp(s.root, { action: "let_go", text: "pointer", entryIds }, ctx);
    s.faux.setResponses([call("window", { action: "list" }), done]);
    await (await s.root.submit({ type: "input", content: "list" }, ctx)).wait(ctx);
    const list = JSON.parse(await output(s.root, "window"));
    assert.equal(list.entries[2].name, "turn:" + ids[2]);
    assert.equal(list.entries[2].preview, "pointer");
    assert.equal(list.entries[2].inContext, false);
    s.faux.setResponses([call("window", { action: "bring_back", entryIds }), done]);
    await (await s.root.submit({ type: "input", content: "restore" }, ctx)).wait(ctx);
    assert.deepEqual(JSON.parse(await output(s.root, "window")).restored, entryIds);
    assert.ok((await s.root.context(ctx)).messages.some(m => m.content === "record-3"));
    await windowOp(s.root, { action: "handoff", text: "note" }, ctx);
    await windowOp(s.root, { action: "bring_back", entryIds }, ctx);
    const before = await readFullAncestryEntries(s.root, ctx);
    assert.equal(await windowOp(s.root, { action: "bring_back", entryIds }, ctx), true);
    assert.equal((await readFullAncestryEntries(s.root, ctx)).length, before.length);
    const full = await buildFullContextInventory(s.root, s.models, ctx);
    assert.equal(full.items[2].inContext, true);
    assert.equal(full.tokens, full.items.reduce((sum, item) => sum + item.tokens!, 0));
  } finally { await s.close(); }
});

test("Pi system, empty edit markers and terminal assistants contribute neither entries nor tokens", () => {
  const entries: EntryRecord[] = [];
  const add = (kind: string, model?: EntryRecord["model"], data?: JsonObject) => entries.push({
    id: (entries.length + 1) as EntryId, conversationId: 1 as EntryRecord["conversationId"], kind, model, data,
  });
  add("pi.system", [{ role: "system", content: "hidden", timestamp: 0 }]);
  add("rph.window");
  add("rph.excise", []);
  for (const stopReason of ["aborted", "error", "deferred"] as const)
    add("pi.assistant", [fauxAssistantMessage("failed", { stopReason })]);
  const failed = { ...fauxAssistantMessage("discard"), status: "error" };
  add("pi.assistant", [failed]);
  add("rph.window", [failed, { role: "user", content: "kept", timestamp: 0 }], { attachment: "required_outlined" });
  add("pi.assistant", [fauxAssistantMessage("done")]);
  const inv = buildContextInventory(entries, { estimate: { charsPerToken: 2 } });
  assert.equal(inv.tokens, 4);
  assert.deepEqual(inv.items, [
    { entryId: 8, kind: "user", role: "user", inContext: true, omitted: false, tokens: 2,
      attachment: "required_outlined", preview: "kept" },
    { entryId: 9, kind: "assistant", role: "assistant", inContext: true, omitted: false, tokens: 2, preview: "done" },
  ]);
});

test("window exposes no artifact lock and Pi rejects a lock request", async () => {
  const s = await session();
  try {
    const tool = createWindowTool({ harness: () => s.harness });
    const fields = tool.parameters.properties;
    assert.ok(fields && typeof fields === "object" && !Object.hasOwn(fields, "lock"));
    const reply = await s.invoke("window", { lock: { name: "draft" } });
    assert.doesNotMatch(reply, /"locked":true/);
    const last = (await s.root.context(ctx)).messages.findLast(m => m.role === "toolResult");
    assert.equal(last?.isError, true);
  } finally { await s.close(); }
});
