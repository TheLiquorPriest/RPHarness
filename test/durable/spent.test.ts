// What a run a restart cut off spent, read from a conversation's record (task 4.87): the calls of the
// run as their stamps name them, oldest first, back to the newest answer of another run, each try a
// call, and the highest number of each agent's, which a take-up numbers on from. Every answer is
// invented.
import { expect, test } from "bun:test";
import type { AssistantMessage, StopReason } from "@earendil-works/pi-ai";
import type { Cursor, EntryRecord } from "@earendil-works/pi-durable";
import type { AgentRef } from "../../src/contract";
import { type CallStamp, cutCall, runCalls, stamp, stampOf } from "../../src/durable/spent";

const LEAD: AgentRef = { id: "keeper-1", definition: "keeper", job: "job-1" };
const HELPER: AgentRef = { id: "scout-1", definition: "scout", parent: "keeper-1", job: "job-1" };

function answer(stop: StopReason, input: number, output: number, cost: number, at: number): AssistantMessage {
  return { role: "assistant", content: stop === "aborted" ? [{ type: "text", text: "Fixture: half a lamp" }] : [{ type: "text", text: "Fixture: the lamp." }], api: "anthropic-messages", provider: "anthropic", model: "fixture-model", usage: { input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output, cost: { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost } }, stopReason: stop, timestamp: at };
}

function stamped(message: AssistantMessage, of: Omit<CallStamp, "connection" | "model">): AssistantMessage {
  stamp(message, message.timestamp, { ...of, connection: "Harbour", model: "fixture-model" });
  return message;
}

/** A conversation's entries, oldest first, read back newest first two at a time, as Pi's scan pages them. */
function pages(entries: readonly Omit<EntryRecord, "id" | "conversationId">[]): (cursor: Cursor | undefined) => Promise<{ items: EntryRecord[]; next?: Cursor }> {
  const all = entries.map((entry, at) => ({ ...entry, id: at + 1, conversationId: 7 }) as unknown as EntryRecord).reverse();
  return async (cursor) => {
    const from = cursor === undefined ? 0 : Number(cursor);
    const items = all.slice(from, from + 2);
    return { items, ...(from + 2 < all.length ? { next: String(from + 2) as unknown as Cursor } : {}) };
  };
}

const assistant = (message: AssistantMessage) => ({ kind: "pi.assistant", model: [message] });

test("a run's calls are read back to the newest answer of another run: each try a call, a stopped piece cut short and unpriced where its model's price was not known, a call never made counting nothing, and each agent's highest number", async () => {
  const unmade = stamped(answer("error", 0, 0, 0, 160), { run: "job-1", agent: LEAD, call: 3, operation: "job", priced: true });
  unmade.diagnostics = [...(unmade.diagnostics ?? []), { type: "connection_gone", timestamp: 160 }];
  const read = await runCalls(
    pages([
      assistant(stamped(answer("stop", 900, 90, 0.9, 100), { run: "turn-0", agent: { id: "lead", definition: "lead" }, call: 5, operation: "lead", priced: true })),
      // Carried from an earlier build, and the seat's own answer: no stamp, no call of the run.
      assistant(answer("stop", 0, 0, 0, 110)),
      assistant(stamped(answer("toolUse", 500, 20, 0.5, 120), { run: "job-1", agent: LEAD, call: 1, operation: "job", priced: true })),
      { kind: "pi.user", model: [{ role: "user", content: "Fixture: go on.", timestamp: 125 }] },
      assistant(stamped(answer("error", 300, 0, 0.3, 130), { run: "job-1", agent: LEAD, call: 2, operation: "job", priced: true })),
      assistant(answer("stop", 0, 0, 0, 140)),
      assistant(stamped(answer("aborted", 400, 4, 0, 150), { run: "job-1", agent: HELPER, call: 1, operation: "sub" })),
      assistant(unmade),
    ]),
    "job-1",
  );
  expect(read.through).toEqual({ "keeper-1": 3, "scout-1": 1 });
  expect(read.calls.map(({ call }) => [call.key.agent, call.key.call, call.usage.calls, call.usage.input, call.usage.output, call.usage.cost?.total ?? null, call.cutShort ?? false, call.at])).toEqual([
    ["keeper-1", 1, 1, 500, 20, 0.5, false, 120],
    ["keeper-1", 2, 1, 300, 0, 0.3, false, 130],
    ["scout-1", 1, 1, 400, 4, null, true, 150],
    ["keeper-1", 3, 0, 0, 0, null, false, 160],
  ]);
  expect(read.calls[2]!.call).toMatchObject({ agent: HELPER, operation: "sub", connection: "Harbour", model: "fixture-model" });
});

test("a call stamped once keeps its stamp, a fact learnt later is set on it, and a cut call with no piece counts a call with its spend estimated beside none", () => {
  const message = answer("stop", 1, 1, 0, 10);
  const details = stamp(message, 10, { run: "r", agent: LEAD, call: 1, connection: "Harbour", model: "m" });
  stamp(message, 11, { run: "r", agent: LEAD, call: 2, connection: "Gull", model: "m" });
  details["priced"] = true;
  expect(stampOf(message)).toEqual({ run: "r", agent: LEAD, call: 1, connection: "Harbour", model: "m", priced: true });
  expect(message.diagnostics).toHaveLength(1);
  expect(cutCall({ run: "r", agent: LEAD, call: 4, connection: "Harbour", model: "m" }, 20, { input: 700, output: 0 })).toEqual({
    key: { run: "r", agent: "keeper-1", call: 4 },
    agent: LEAD,
    connection: "Harbour",
    model: "m",
    at: 20,
    usage: { calls: 1, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, estimated: { calls: 1, input: 700, output: 0 } },
    cutShort: true,
  });
});
