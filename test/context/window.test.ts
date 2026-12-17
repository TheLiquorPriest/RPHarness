// PLAN §3. Real Pi context, SQLite entries and faux provider requests with invented text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { Evidence, exciseActorEntries, recordEvidence, resolveAttachments, windowOp } from "../../src/context/index.ts";
import { ctx, seat } from "../core/session.ts";

test("attachment ceilings are explicit, durable, and reveal nothing behind the wall", async () => {
  const session = await seat();
  try {
    const attachments = await resolveAttachments(session.guidance, [
      { name: "chapter", required: true, text: "ink" },
      { name: "book", required: true, text: "oversized", outline: "I\nII" },
      { name: "note", text: "outline only", outline: "A" },
      { name: "locked", text: "private", outline: "also private", unreached: true },
      { name: "absent" },
    ], { doorTokens: 1, ceilingTokens: 2, estimate: { charsPerToken: 3 } });
    const { root, harness } = session;
    await root.commit(tx => recordEvidence(tx, root.id, "first", attachments.map(a => a.evidence)), ctx);
    const doc = await harness.snapshot(Evidence, root.id + ":first", ctx);
    assert.deepEqual(doc?.items.map(a => a.state),
      ["required_read", "required_outlined", "reference", "missing", "missing"]);
    assert.equal(attachments[0].text, "ink");
    assert.match(attachments[1].text, /required_outlined.*3 tokens.*I II/);
    assert.doesNotMatch(JSON.stringify(attachments), /private|oversized|outline only/);
    assert.doesNotMatch(JSON.stringify(doc), /ink|private/);
  } finally { await session.close(); }
});

test("zoom and pre-wake retraction persist without altering history or repeating the prompt map", async () => {
  const session = await seat({ promptMap: { items: [{ marker: "desk", kind: "notes", tokens: 2 }] } });
  try {
    const { root, harness, faux } = session;
    const write = await (await root.submit({ type: "write", entry: { kind: "test.input",
      model: [{ role: "user", content: "redacted", timestamp: 1 }] } }, ctx)).wait(ctx);
    const target = write.entry!;
    const active = async () => JSON.stringify((await root.context(ctx)).messages);
    await windowOp(root, { action: "let_go", entryIds: [target], text: "shelf" });
    assert.match(await active(), /shelf/);
    assert.doesNotMatch(await active(), /redacted/);
    await windowOp(root, { action: "bring_back", entryIds: [target] });
    assert.match(await active(), /redacted/);
    await exciseActorEntries(harness, root.id, [target], "cleared");
    const requests: string[] = [];
    faux.setResponses([1, 2].map(() => c => {
      requests.push(JSON.stringify(c.messages));
      return fauxAssistantMessage("seen");
    }));
    for (const content of ["take-in", "next"])
      await (await root.submit({ type: "input", content }, ctx)).wait(ctx);
    assert.match(requests[0], /cleared.*take-in/);
    assert.match(requests[0], /desk/);
    assert.doesNotMatch(requests.join(""), /redacted/);
    assert.equal((await root.context(ctx)).entries.filter(e => e.kind === "pi.system").length, 1);
    await assert.rejects(windowOp(root, { action: "bring_back", entryIds: [target] }), /entry_retracted/);
    await windowOp(root, { action: "handoff", text: "one note" });
    assert.match(await active(), /one note/);
    assert.doesNotMatch(await active(), /take-in/);
    const reopened = await session.reopen();
    assert.match(JSON.stringify((await reopened.root.entries({ minEntryId: target, maxEntryId: target }, 1, undefined, ctx)).items),
      /redacted/);
    assert.doesNotMatch(JSON.stringify((await reopened.root.context(ctx)).messages), /redacted/);
  } finally { await session.close(); }
});

test("a cut after handoff removes just the restored witness and fences its original", async () => {
  const session = await seat();
  try {
    const { root, harness } = session;
    const entries = await root.commit(async tx => Promise.all(["swan", "gull"].map(content =>
      tx.appendEntry(root.id, { kind: "test.observation", model: [{ role: "user", content, timestamp: 1 }] }))), ctx);
    await windowOp(root, { action: "handoff", text: "birds" });
    await windowOp(root, { action: "bring_back", entryIds: entries.map(e => e.id) });
    await exciseActorEntries(harness, root.id, [entries[0].id]);
    const context = JSON.stringify((await root.context(ctx)).messages);
    assert.match(context, /gull/);
    assert.doesNotMatch(context, /swan/);
  } finally { await session.close(); }
});

test("native compaction uses the selected model and guidance on both sides of D2", async () => {
  const session = await seat({ compactionModel: { provider: "studio", modelId: "pen" },
    actors: [{ id: "lead", agent: { extensions: [] } }],
    settings: { compaction: { keepRecentTokens: 1 } } });
  try {
    const { faux, root, harness, guidance } = session;
    const requests: { model: string; text: string }[] = [];
    faux.setResponses(["silver summary", "answer"].map(text => (context, _opts, _state, model) => {
      requests.push({ model: model.id, text: context.messages.map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n") });
      return fauxAssistantMessage(text);
    }));
    for (const content of ["early ink", "new ink"]) await root.submit({ type: "write", entry: {
      kind: "test.line", model: [{ role: "user", content, timestamp: 1 }],
    } }, ctx);
    const task = await harness.waitForTask(await root.compact("preserve ink", ctx), ctx);
    assert.equal(task.state.outcome.status, "completed");
    const head = (await root.context(ctx)).head;
    assert.equal(head?.kind, "pi.compaction");
    assert.match(JSON.stringify(head?.model), /silver summary/);
    assert.ok(requests[0].text.includes((await guidance.prompt("compaction"))!));
    assert.match(requests[0].text, /preserve ink[\s\S]*early ink/);
    assert.doesNotMatch(requests[0].text, /new ink/);
    await (await root.submit({ type: "continue" }, ctx)).wait(ctx);
    assert.deepEqual(requests.map(r => r.model), ["pen", "ink"]);
    assert.ok(requests[1].text.includes((await guidance.prompt("carried", { run: true, summary: "silver summary" }))!));
    assert.doesNotMatch(JSON.stringify(requests), /conversation history before this point|<summary>|context summarization assistant/);
    assert.ok((await harness.usage(ctx)).models["studio/pen"].totalTokens > 0);
  } finally { await session.close(); }
});
