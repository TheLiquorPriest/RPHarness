// CONTRACT §5.1. Invented Pi AI turns run real QuickJS workers and Pi
// Durable tasks. Closing the Harness cuts off a live nested invocation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineDoc, defineTool, LiveDoc, type Conversation } from "@earendil-works/pi-durable";
import { CodemodeStoreDoc } from "@earendil-works/pi-durable/codemode";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj, str } from "@earendil-works/pi-schema";
import { createCodemodeExtension } from "../../src/tools/codemode/extension.ts";
import { CodemodeJournalDoc, CodemodeRunDoc } from "../../src/tools/codemode/replay.ts";
import { guidanceText, result } from "../../src/tools/files/guidance-text.ts";
import { approvalDigest } from "../../src/tools/room/gates.ts";
import { call, ctx, done, eventually, messages, output, session } from "./session.ts";

async function lastScript(root: Conversation) {
  const item = (await messages(root)).findLast(m => m.role === "toolResult" && m.toolName === "codemode");
  assert(item?.role === "toolResult");
  return item;
}

const restarts = {
  sequential: "SQLite restart replays committed effects and receipts and resumes the first unfinished call",
  parallel: "a restart preserves delivery order when the second call finished first",
  changed: "a changed committed argument digest stops replay before a new call",
};
for (const [scenario, title] of Object.entries(restarts)) test(title, async () => {
  const diverged = scenario === "changed", parallel = scenario === "parallel";
  assert.equal(createCodemodeExtension().tools?.[0].replay, "safe");
  let effects = 0, attempts = 0, completed = 0;
  const first = defineTool({
    name: "step_a", description: "invented append", parameters: obj({ value: str() }), structuredOutputSchema: {},
    async execute({ value }) {
      effects++;
      return { ...result({ value: "A", input: value }), details: { receipt: { changed: effects } } };
    },
  });
  const second = defineTool({
    name: "step_b", description: "invented lookup", replay: "safe", parameters: obj({}), structuredOutputSchema: {},
    async execute(_, _api, context) {
      if (++attempts === 1) {
        const signal = context.abortSignal!;
        signal.throwIfAborted();
        await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
        throw new Error("simulated_restart");
      }
      return result("B");
    },
  });
  const finish = defineTool({
    name: "finish_step", description: "invented final insert", parameters: obj({}), structuredOutputSchema: {},
    async execute() { completed++; return result("C"); },
  });
  const dir = await mkdtemp(join(tmpdir(), "codemode-replay-"));
  const open = async () => session({ codemode: {} }, [{ name: "steps", tools: [first, second, finish] }],
    await openNodeSqliteStorage(join(dir, "session.sqlite")));
  let s = await open();
  try {
    const code = parallel ? `
      const b = tools.step_b({});
      const a = tools.step_a({value: "parallel"});
      if ((await Promise.race([b, a])).value !== "A") throw Error("delivery_order");
      return (await a).value + await b + await tools.finish_step({});
    ` : `
      const key = Date.now() + ":" + Math.random();
      const a = await tools.step_a({value: key});
      if (a.input !== key) throw Error("clock_or_seed_changed");
      const b = await tools.step_b({});
      return a.value + b + await tools.finish_step({});
    `;
    const sub = await s.start(call("codemode", { code }));
    await eventually(async () => attempts || undefined);
    const taskId = (await s.harness.snapshot(LiveDoc, s.root.id, ctx))?.tools?.[0].taskId;
    assert(taskId);
    const header = await s.harness.snapshot(CodemodeRunDoc, taskId, ctx);
    assert.equal(header?.runId, taskId);
    assert.equal(header?.status, "running");
    assert.match(header!.codeHash!, /^[a-f0-9]{64}$/);
    const a = await eventually(async () => (await s.harness.snapshot(CodemodeJournalDoc, taskId, ctx))?.entries[0]);
    assert.equal(a.callSeq, parallel ? 2 : 1);
    assert.equal(a.toolName, first.name);
    assert.equal(a.argsDigest, approvalDigest(first.name, { value: (a.structuredOutput as { input: string }).input }));
    assert.deepEqual(a.receipt, { changed: 1 });
    if (diverged) await s.harness.commit(async tx => {
      (await tx.doc(CodemodeJournalDoc, taskId)).entries[0].argsDigest = approvalDigest(first.name, { value: "changed" });
    }, ctx);
    await s.close();
    s = await open();
    s.faux.setResponses([done]);
    assert.equal((await (await s.harness.submission(sub.id, ctx))!.wait(ctx)).status, "done");
    const script = await lastScript(s.root);
    assert.equal(script.isError, diverged);
    assert.equal(effects, 1);
    assert.equal(completed, diverged ? 0 : 1);
    if (diverged) {
      assert.match(await output(s.root, "codemode"), /took another path/);
    } else {
      assert.equal(attempts, 2);
      assert.equal((await output(s.root, "codemode")).split("\n").at(-1), "ABC");
      assert.deepEqual(script.details, {
        calls: (parallel ? [second, first, finish] : [first, second, finish]).map(({ name }) => ({ name, status: "ok" })),
        truncated: false, replayedSteps: 1, receipts: [{ changed: 1 }],
      });
    }
    assert.equal(await s.harness.snapshot(CodemodeJournalDoc, taskId, ctx), undefined);
  } finally { await s.close(); await rm(dir, { recursive: true, force: true }); }
});

test("nested diagnostics and schema-less text survive verbatim with a call trace", async () => {
  const reason = "  First line.\nSecond line.  ";
  const tools = ["plain", "structured"].map(name => defineTool({
    name, description: "invented error", parameters: obj({}),
    ...(name === "structured" ? { structuredOutputSchema: {} } : {}),
    async execute() { return { isError: true, output: [{ type: "text", text: reason }] }; },
  }));
  const withData = defineTool({
    name: "checked", description: "invented failed check", parameters: obj({}), structuredOutputSchema: {},
    async execute() { return result({ code: "bad_input" }, true); },
  });
  const s = await session({ codemode: {} }, [{ name: "errors", tools: [...tools, withData] }]);
  try {
    for (const { name } of tools) {
      const text = await s.invoke("codemode", { code: "return await tools." + name + "({})" });
      assert(text.includes(reason), text);
      const script = await lastScript(s.root);
      assert(script.isError);
      assert.deepEqual(script.details, { truncated: false, replayedSteps: 0, calls: [{ name, status: "error" }] });
    }
    assert.match(await s.invoke("codemode", { code: "return (await tools.checked({})).code" }), /bad_input$/);
    assert.deepEqual((await lastScript(s.root)).details, {
      truncated: false, replayedSteps: 0, calls: [{ name: "checked", status: "error" }],
    });
  } finally { await s.close(); }
});

test("Pi's store forks as of the selected entry and rejects oversized or too-deep writes atomically", async () => {
  const s = await session({ codemode: { maxStoreValueChars: 6, maxStoreTotalChars: 14 } });
  try {
    const run = (code: string) => s.invoke("codemode", { code });
    const prior = defineDoc<{ values: { n: string } }>({
      kind: "rph.codemode.store", version: 1, scope: "conversation", history: "rewindable", fork: "asOf",
      checkpointWhen: () => true, initial: () => ({ values: { n: "old" } }),
    });
    await s.harness.commit(async tx => { await tx.doc(prior, s.root.id); }, ctx);
    assert.match(await run('return load("n")'), /old$/);
    assert.equal(await s.harness.snapshot(prior, s.root.id, ctx), undefined);
    const at = await s.harness.commit(tx => tx.latestEntryId(s.root.id), ctx);
    assert(at);
    await run('store("n", "new")');
    const child = await s.root.fork(at, { ownership: { kind: "ownerless" } }, ctx);
    assert.deepEqual((await s.harness.snapshot(CodemodeStoreDoc, child.id, ctx))?.values, { n: "old" });
    s.faux.setResponses([call("codemode", { code: 'return load("n")' }), done]);
    await (await child.submit({ type: "input", content: "invented fork" }, ctx)).wait(ctx);
    assert.match(await output(child, "codemode"), /old$/);
    assert.match(await run('store("n", "12345")'), /one value may be 6/);
    assert.match(await run('store("n", "bad"); store("x", "bad")'), /14 characters/);
    assert.match(await run('let a = 1; for (let i = 0; i < 791; i++) a = [a]; store("n", a)'), /790/);
    assert.deepEqual((await s.harness.snapshot(CodemodeStoreDoc, s.root.id, ctx))?.values, { n: "new" });
  } finally { await s.close(); }
});

test("the worker enforces Pi's interrupt budget independently of the wall timeout", async () => {
  const s = await session({ codemode: { sandbox: { maxInterruptOps: 10, timeoutMs: 30_000 } } });
  try {
    const response = await s.invoke("codemode", { code: "for (let i = 0; i < 1e7; i++) Math.sqrt(i)" });
    assert(response.includes(guidanceText().prompt("codemode-answers", {}, "timed_out").trim()), response);
    assert((await lastScript(s.root)).isError);
  } finally { await s.close(); }
});
