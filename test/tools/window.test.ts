// CONTRACT-SPEC §3.2. Direct Pi edits and the mounted tool share one branch
// and must not race two restores into the same immutable transcript.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFullAncestryEntries, windowOp } from "../../src/context/index.ts";
import { ctx, session } from "./session.ts";

test("concurrent direct restores write once and a mixed tool request restores only the missing source", async () => {
  const s = await session();
  try {
    const [a, b] = await s.root.commit(tx => Promise.all(["ink", "paper"].map(content =>
      tx.appendEntry(s.root.id, { kind: "test.input", model: [{ role: "user", content, timestamp: 1 }] }))), ctx);
    const history = () => readFullAncestryEntries(s.root, ctx);
    await windowOp(s.root, { action: "let_go", entryIds: [a.id, b.id] }, ctx);
    const restore = () => windowOp(s.root, { action: "bring_back", entryIds: [a.id] }, ctx);
    assert.deepEqual(await Promise.all([restore(), restore()]), [true, true]);
    assert.equal((await history()).filter(e => e.kind === "rph.window").length, 2);
    const reply = JSON.parse(await s.invoke("window", { bring_back: [a.id, b.id, a.id] }));
    assert.deepEqual(reply.restored, [b.id]);
    assert.deepEqual(reply.alreadyCarried, [a.id]);
    const edits = (await history()).findLast(e => e.kind === "rph.window")?.edits;
    assert.deepEqual(edits?.map(edit => edit.target), [b.id]);
  } finally { await s.close(); }
});

test("a handoff can keep an old source without retaining the rest of the branch", async () => {
  const s = await session();
  try {
    const [first, second] = await s.root.commit(async tx => {
      const line = () => tx.appendEntry(s.root.id, { kind: "test.line",
        model: [{ role: "user", content: "held", timestamp: 0 }] });
      const ids = [(await line()).id, (await line()).id];
      for (let i = 0; i < 70; i++) await tx.appendEntry(s.root.id, { kind: "test.line",
        model: [{ role: "user", content: "other", timestamp: i }] });
      return ids;
    }, ctx);
    const contents = async () => (await s.root.context(ctx)).messages.map(message => message.content);
    await windowOp(s.root, { action: "handoff", entryIds: [first, second], text: "note" }, ctx);
    assert.deepEqual(await contents(), ["note", "held", "held"]);
    await windowOp(s.root, { action: "let_go", entryIds: [first] }, ctx);
    assert.deepEqual(await contents(), ["note", "held"]);
    await windowOp(s.root, { action: "bring_back", entryIds: [first, second] }, ctx);
    assert.deepEqual(await contents(), ["note", "held", "held"]);
  } finally { await s.close(); }
});
