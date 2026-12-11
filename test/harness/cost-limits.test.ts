// A count that exists to hold a limit carries no cost (the owner's ruling on 4.83 × 4.44): a turn's
// limits count and a job's `counted` hold calls and tokens, all a limit reads, whatever is counted
// into them; what a thing cost is told where its own spending is reported, a turn's own count, a job's
// `usage`, a piece's own run, an agent's. And a limit lets through exactly the same with priced calls
// as with unpriced. On a priced model over Anthropic's API, and on a compatible server that nobody
// prices, answered from a script. Every name, text and key is invented.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { JobView, TraceRecord, Usage } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { ENTRY_SPENT, isStoredSessionDoc, SESSION_DOC } from "../../src/durable/session-record";
import { entriesOf } from "../../src/durable/view";
import { anthropicStream, anthropicTurn } from "../model/support";
import { CHARACTER, CHAT, request, type Stage, stage, USER } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

type Ended = TraceRecord & { event: Extract<TraceRecord["event"], { kind: "call_ended" }> };

const PRICED = { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" } as const;
const UNPRICED = { name: "Harbour", provider: "anthropic-compatible", auth: "key", baseUrl: "http://127.0.0.1:8081", model: "harbour-model", limits: { "harbour-model": { contextWindow: 200_000, maxTokens: 8_000 } } } as const;
const KEY = "sk-ant-api03-fixture-0123456789abcdef";

/** A server that answers each request with `answer`'s events, given the request's body. */
function server(answer: (body: string) => Record<string, unknown>[]): typeof globalThis.fetch {
  return Object.assign(async (_url: unknown, init?: RequestInit) => new Response(anthropicStream(answer(String(init?.body ?? ""))), { status: 200, headers: { "content-type": "text/event-stream" } }), { preconnect: (): void => undefined });
}

/** A stage on one connection, its default. */
async function staged(fetch: typeof globalThis.fetch, connection: typeof PRICED | typeof UNPRICED, more: Partial<Parameters<typeof stage>[0]> = {}): Promise<Stage> {
  const s = (open = await stage({ fetch, answers: [], ...more }));
  const saved = await s.harness.models.save(USER, connection, KEY);
  await s.harness.models.setDefault(USER, saved.id);
  return s;
}

/** The sum of the costs of `records`' calls. */
function costOf(records: readonly Ended[]): number {
  return records.reduce((total, record) => total + (record.event.usage.cost?.total ?? 0), 0);
}

/** A usage's calls and tokens alone. */
function counts(usage: Usage | undefined): Pick<Usage, "calls" | "input" | "output"> {
  return { calls: usage?.calls ?? -1, input: usage?.input ?? -1, output: usage?.output ?? -1 };
}

const SCOUT = "---\nname: scout\ndescription: Fixture scout.\nmodel: default\ntools: [say]\n---\nFixture scout: walk where you are sent.\n";
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\nstanding: true\ntools: []\n---\nFixture keeper: you keep your post.\n";

test("a job that woke a standing piece: its usage carries its own agents' cost, its counted the calls and tokens of both and no cost, and the piece's own run reports the piece's cost", async () => {
  let scoutCalls = 0;
  const s = await staged(
    server((body) => {
      if (body.includes("Fixture keeper: you keep your post.")) return anthropicTurn({ text: "Fixture keeper: the lamp is trimmed.", usage: { input: 3_000, output: 300 } });
      scoutCalls += 1;
      return scoutCalls === 1 ? anthropicTurn({ tool: { id: "toolu_s1", name: "say", input: { to: "@keeper", text: "Fixture words: trim the lamp." } }, usage: { input: 1_000, output: 100 } }) : anthropicTurn({ text: "Fixture scout: word is sent.", usage: { input: 1_200, output: 50 } });
    }),
    PRICED,
    { durable: true, files: { ".agents/scout.md": SCOUT, ".agents/keeper.md": KEEPER } },
  );
  const started = await s.harness.jobs!.start(request("t1").scope, { agent: "scout", brief: "Fixture brief: send word to the keeper." });
  if ("refused" in started) throw new Error(started.refused);
  await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.id === started.id && record.event.job.state === "done"));
  const ended = s.trace.of("call_ended") as Ended[];
  const scout = ended.filter((record) => record.agent?.definition === "scout");
  const keeper = ended.filter((record) => record.agent?.definition === "keeper");
  expect([scout.length, keeper.length]).toEqual([2, 1]);
  const job = (await s.harness.jobs!.get(USER, started.id)) as JobView;
  // Its report: its own agents', with their cost.
  expect(counts(job.usage)).toEqual({ calls: 2, input: 2_200, output: 150 });
  expect(job.usage.cost?.total).toBeCloseTo(costOf(scout), 12);
  // Its limits' count: the piece's call and tokens too, and no cost.
  expect(counts(job.counted)).toEqual({ calls: 3, input: 5_200, output: 450 });
  expect(job.counted?.cost).toBeUndefined();
  // The piece's own run reports what it cost.
  const piece = s.trace.of("run_started").find((record) => record.event.run === "stretch")?.run;
  const pieceUsage = s.trace.of("run_ended").find((record) => record.run === piece)?.event.outcome.usage;
  expect(counts(pieceUsage)).toEqual({ calls: 1, input: 3_000, output: 300 });
  expect(pieceUsage?.cost?.total).toBeCloseTo(costOf(keeper), 12);
}, 30_000);

/** A turn's spend marks in its Pi session record (`rph.spent` entries): what its runs had spent (its own count) and what its limits had counted. */
async function marks(s: Stage): Promise<{ usage: Usage; limits?: { usage: Usage } }[]> {
  await s.harness.close();
  const seat = await Seat.open({ file: join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: () => undefined });
  try {
    const snap = await seat.harness.snapshot(SESSION_DOC, "s1", BACKGROUND_CONTEXT);
    if (!isStoredSessionDoc(snap)) return [];
    const convId = snap.turns["t1"]?.conversationId;
    if (convId === undefined) return [];
    const handle = await seat.harness.conversation(convId as ConversationId, BACKGROUND_CONTEXT);
    if (handle === undefined) return [];
    const out: { usage: Usage; limits?: { usage: Usage } }[] = [];
    for (const entry of await entriesOf(handle, BACKGROUND_CONTEXT)) {
      if (entry.kind !== ENTRY_SPENT || typeof entry.data !== "object" || entry.data === null || Array.isArray(entry.data)) continue;
      out.push(entry.data as unknown as { usage: Usage; limits?: { usage: Usage } });
    }
    return out;
  } finally {
    await seat.close();
  }
}

test("a turn's report carries its own agents' cost across a continue, and its limits count, carried on with, holds their calls and tokens and no cost", async () => {
  let n = 0;
  const s = await staged(
    server(() => {
      n += 1;
      return n === 1 ? anthropicTurn({ tool: { id: "toolu_1", name: "todo", input: { items: [{ text: "look at the sea", done: false }] } }, usage: { input: 1_000, output: 200 } }) : anthropicTurn({ text: "<reply>The sea is grey.</reply>", usage: { input: 2_000, output: 100 } });
    }),
    PRICED,
    { durable: true, config: "limits:\n  turn:\n    calls: 1\n" },
  );
  const first = (await s.turn(request("t1", { lead: "lead" }))).outcome;
  expect(first.status).toBe("limit");
  const later = (await s.turn(request("t1", { lead: "lead", resume: { more: { calls: 1 } } }))).outcome;
  expect(later.status).toBe("released");
  const [one, two] = (s.trace.of("call_ended") as Ended[]).map((record) => record.event.usage.cost?.total ?? 0);
  // Each run's report: its own part, with its cost.
  expect(first.usage.cost?.total).toBeCloseTo(one ?? -1, 12);
  expect(later.usage.cost?.total).toBeCloseTo(two ?? -1, 12);
  // The marks: the turn's own count with the cost of both runs' calls; its limits count, carried into the later run, the calls and tokens of both and no cost.
  const kept = await marks(s);
  expect(kept).toHaveLength(2);
  for (const mark of kept) expect([mark.limits !== undefined, mark.limits?.usage.cost]).toEqual([true, undefined]);
  const last = kept.at(-1);
  expect(counts(last?.limits?.usage)).toEqual({ calls: 2, input: 3_000, output: 300 });
  expect(last?.usage.cost?.total).toBeCloseTo((one ?? 0) + (two ?? 0), 12);
}, 30_000);

const LIMITED = "---\nname: author\ndescription: Fixture author.\nmodel: default\ntools: [todo]\nlimits: { calls: 3 }\n---\nFixture author: you note what you see.\n";

test("a limit on calls or tokens lets through exactly the same with priced calls as with unpriced", async () => {
  const note = (n: number): Record<string, unknown>[] => anthropicTurn({ tool: { id: `toolu_${n}`, name: "todo", input: { items: [{ text: `look ${n}`, done: false }] } }, usage: { input: 1_000, output: 100 } });
  /** Where the turn stops, on `connection`, under `config`: its status, the limit it names, and its calls. */
  const stopped = async (connection: typeof PRICED | typeof UNPRICED, config: string): Promise<unknown> => {
    let n = 0;
    const s = await staged(server(() => note((n += 1))), connection, { config, files: { ".agents/author.md": LIMITED } });
    const { outcome } = await s.turn(request("t1", { lead: "author" }));
    const priced = (s.trace.of("call_ended") as Ended[]).every((record) => record.event.usage.cost !== undefined);
    await open?.close();
    open = undefined;
    return { status: outcome.status, limit: outcome.limit, calls: outcome.usage.calls, priced };
  };
  for (const config of ["limits:\n  turn:\n    calls: 2\n", "limits:\n  turn:\n    tokens: 2500\n", ""]) {
    const priced = await stopped(PRICED, config);
    const unpriced = await stopped(UNPRICED, config);
    expect(priced).toMatchObject({ priced: true });
    expect(unpriced).toMatchObject({ priced: false });
    expect({ ...(priced as object), priced: undefined }).toEqual({ ...(unpriced as object), priced: undefined });
  }
}, 60_000);
