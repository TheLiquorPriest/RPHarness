// The turn's writer kept warm between its parts (series 1.2's plan, its section 5.1), in whole turns
// through the model layer on Anthropic's API: while the lead works on after a part, the writer's last
// request is read once more, for one token, before the cache's short lifetime lapses, so that its
// next part still reads the cache; the read is traced as the writer's, operation `warm`. A writer that
// stands is read the same way between its `write_reply` calls. Nothing is read once the reply is
// released, nor once the turn is stopped, nor with `calls.cacheWarm` off; a live writer that stands,
// its reply released in the middle of its stretch, has its session ended once the stretch has
// settled. A warm read's spend is kept with its writer's conversation in Pi's ledger. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { anthropicStream, anthropicTurn, eventStream, scriptedFetch, type Sent } from "../model/support";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Cursor, UsageDoc } from "@earendil-works/pi-durable";
import { Seat } from "../../src/durable/seat";
import { CHAT, request, type Stage, stage, USER } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEY = "sk-ant-api03-Wren0123456789abcdefHale";
/** When pi-ai's rule reads a request asked the short lifetime again: nine tenths of its five minutes. */
const DUE = 270_000;
const SHORT = 300_000;
const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [write_reply, reply_release]\ngiven: [prompt:*]\nwriter: scribe\n---\nFixture chief: you run the turn.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture writer.\nmodel: default\ntools: []\ngiven: [prompt:*, brief]\n---\nFixture scribe: you write the reply.\n";

const tool = (id: string, name: string, input: Record<string, unknown>) => eventStream(anthropicStream(anthropicTurn({ tool: { id, name, input } })));
const text = (said: string) => eventStream(anthropicStream(anthropicTurn({ text: said })));

/** A body as sent. */
const bodyOf = (sent: Sent): Record<string, unknown> => sent.body as Record<string, unknown>;
/** Whether a request is a warm read: one token asked. */
const isWarm = (sent: Sent): boolean => bodyOf(sent)["max_tokens"] === 1;
/** Whether a request is the writer's. */
const isScribe = (sent: Sent): boolean => sent.text.includes("Fixture scribe: you write the reply.");

/** A provider's server: every request it was sent, and the gate that holds the lead's request for the second part. */
interface Provider {
  fetch: typeof globalThis.fetch;
  sent: Sent[];
  open(): void;
}

/**
 * A provider that answers the turn's calls in order (a part, its text, the lead's next part held
 * until `open`, its text, the release, the lead's last words) and every warm read at once, from the
 * cache.
 */
function provider(): Provider {
  const gate = Promise.withResolvers<void>();
  const answers = [
    () => tool("toolu_1", "write_reply", { part: "arrival", brief: "Fixture brief: Wren reaches the quay." }),
    () => text("Wren reaches the quay."),
    async () => {
      await gate.promise;
      return tool("toolu_2", "write_reply", { part: "turn", brief: "Fixture brief: the boat is gone." });
    },
    () => text("The boat is gone."),
    () => tool("toolu_3", "reply_release", {}),
    () => text("Done."),
  ];
  let calls = 0;
  const { fetch, sent } = scriptedFetch((one) => {
    if (isWarm(one)) return eventStream(anthropicStream(anthropicTurn({ text: "A", usage: { input: 3, output: 1, cacheRead: 900 } })));
    const answer = answers[calls] ?? (() => text("Nothing more."));
    calls += 1;
    return answer();
  });
  return { fetch, sent, open: () => gate.resolve() };
}

/**
 * Waits, the clock standing, for what is under way to bring `holds` about. The turn writes its files
 * on the disk, which turns of the event loop alone do not finish: the wait is in real time, as the
 * model layer's own warm tests wait.
 */
async function until(holds: () => boolean): Promise<void> {
  for (let waited = 0; waited < 600 && !holds(); waited++) await Bun.sleep(5);
}

/** A stage on one Anthropic connection, the user's default, over `provider`'s fetch. */
async function staged(served: Provider, config?: string, scribe = SCRIBE, more: Partial<Parameters<typeof stage>[0]> = {}): Promise<Stage> {
  const s = (open = await stage({ files: { ".agents/chief.md": CHIEF, ".agents/scribe.md": scribe }, fetch: served.fetch, answers: [], ...(config !== undefined ? { config } : {}), ...more }));
  const saved = await s.harness.models.save(USER, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, KEY);
  await s.harness.models.setDefault(USER, saved.id);
  return s;
}

/** The turn under way, held where the lead's request for the second part has gone out: the writer's first part is written. */
async function heldBetweenParts(s: Stage, served: Provider, signal?: AbortSignal): Promise<{ turn: ReturnType<Stage["turn"]> }> {
  const turn = s.turn(request("t1", { lead: "chief" }), undefined, signal);
  await until(() => served.sent.filter((one) => !isWarm(one)).length >= 3);
  expect(served.sent.filter((one) => !isWarm(one)).length).toBe(3);
  return { turn };
}

test("the writer is read once more between its parts, before its cache lapses, as the writer's own warm read; its next part goes on from what the read kept", async () => {
  const served = provider();
  const s = await staged(served);
  const { turn } = await heldBetweenParts(s, served);

  s.clock.advance(DUE);
  await until(() => served.sent.some((one) => isWarm(one) && isScribe(one)));
  served.open();
  const { outcome } = await turn;
  expect(outcome).toMatchObject({ status: "released", reply: "Wren reaches the quay.\n\nThe boat is gone." });

  const scribe = served.sent.filter(isScribe);
  // Its first part, the read between, and its second part.
  expect(scribe.map(isWarm)).toEqual([false, true, false]);
  const [first, warm, second] = scribe.map(bodyOf);
  // The read is the first part's request, asked for one token: what the cache keeps of it is what the second part begins with.
  expect(warm!["messages"]).toEqual(first!["messages"]);
  // Each message as the API reads it, its marks left out: a text alone is one text block.
  const said = (body: Record<string, unknown>): unknown[] =>
    (JSON.parse(JSON.stringify(body["messages"], (key, value: unknown) => (key === "cache_control" ? undefined : value))) as { role: string; content: unknown }[]).map(({ role, content }) => ({ role, content: typeof content === "string" ? [{ type: "text", text: content }] : content }));
  expect(said(second!).slice(0, said(first!).length)).toEqual(said(first!));
  // The read is traced as the writer's, operation `warm`, with what it read from the cache.
  const read = s.trace.of("agent_started").filter((record) => record.event.operation === "warm" && record.agent?.definition === "scribe");
  expect(read).toHaveLength(1);
  const ended = s.trace.of("call_ended").find((record) => record.agent?.id === read[0]?.agent?.id);
  expect(ended?.event.usage.cacheRead).toBe(900);
});

test("a warm read's spend is kept with its writer's conversation in Pi's ledger, under the connection and model the conversation is configured to", async () => {
  const served = provider();
  const s = (open = await stage({ files: { ".agents/chief.md": CHIEF, ".agents/scribe.md": SCRIBE }, fetch: served.fetch, answers: [], durable: true }));
  const saved = await s.harness.models.save(USER, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, KEY);
  await s.harness.models.setDefault(USER, saved.id);
  const { turn } = await heldBetweenParts(s, served);
  s.clock.advance(DUE);
  await until(() => served.sent.some((one) => isWarm(one) && isScribe(one)));
  served.open();
  expect((await turn).outcome.status).toBe("released");
  const traced = s.trace.of("call_ended").reduce((n, record) => n + record.event.usage.cacheRead, 0);
  expect(traced).toBeGreaterThanOrEqual(900);
  const file = await s.env.durable!.file({ user: USER, chat: CHAT, session: "s1" });
  await s.restart(true);
  const seat = await Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: () => undefined });
  try {
    const keys = new Set<string>();
    let read = 0;
    let cursor: Cursor | undefined;
    for (;;) {
      const page = await seat.harness.commit((tx) => tx.scanConversations({}, 500, cursor), BACKGROUND_CONTEXT);
      for (const record of page.items) {
        const usage = await seat.harness.snapshot(UsageDoc, record.id, BACKGROUND_CONTEXT);
        for (const [key, spent] of Object.entries(usage?.models ?? {})) {
          keys.add(key);
          read += spent.cacheRead;
        }
      }
      if (page.next === undefined) break;
      cursor = page.next;
    }
    // Every request on the user's account, the warm read among them, under the conversation's own key.
    expect([...keys]).toEqual([`connection:${saved.id}/claude-sonnet-4-5`]);
    expect(read).toBe(traced);
  } finally {
    await seat.close();
  }
});

test("a writer that stands is read once more between its `write_reply` calls the same way: its last stretch's request", async () => {
  const served = provider();
  const s = await staged(served, undefined, SCRIBE.replace("tools: []\n", "standing: true\ntools: []\n"), { durable: true });
  const { turn } = await heldBetweenParts(s, served);

  s.clock.advance(DUE);
  await until(() => served.sent.some((one) => isWarm(one) && isScribe(one)));
  served.open();
  expect((await turn).outcome).toMatchObject({ status: "released", reply: "Wren reaches the quay.\n\nThe boat is gone." });

  const scribe = served.sent.filter(isScribe);
  expect(scribe.map(isWarm)).toEqual([false, true, false]);
  expect(bodyOf(scribe[1]!)["messages"]).toEqual(bodyOf(scribe[0]!)["messages"]);
  expect(s.trace.of("stretch_began")).toHaveLength(2);
  // Its reply released and the turn over, it is read no more.
  s.clock.advance(2 * SHORT);
  await s.clock.idle();
  expect(served.sent.filter((one) => isWarm(one) && isScribe(one))).toHaveLength(1);
});

test("once the reply is released the writer is read no more, and with `calls.cacheWarm` off it is never read", async () => {
  const served = provider();
  const s = await staged(served);
  served.open();
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });
  s.clock.advance(2 * SHORT);
  await s.clock.idle();
  expect(served.sent.filter((one) => isWarm(one) && isScribe(one))).toEqual([]);
  await s.close();
  open = undefined;

  const off = provider();
  const quiet = await staged(off, "calls:\n  cacheWarm: false\n");
  const { turn } = await heldBetweenParts(quiet, off);
  quiet.clock.advance(DUE);
  await quiet.clock.idle();
  off.open();
  expect((await turn).outcome).toMatchObject({ status: "released" });
  quiet.clock.advance(2 * SHORT);
  await quiet.clock.idle();
  expect(off.sent.filter(isWarm)).toEqual([]);
});

test("a turn stopped between the writer's parts reads it no more", async () => {
  const served = provider();
  const s = await staged(served);
  const stop = new AbortController();
  const { turn } = await heldBetweenParts(s, served, stop.signal);
  stop.abort();
  await turn;
  s.clock.advance(2 * SHORT);
  await s.clock.idle();
  expect(served.sent.filter((one) => isWarm(one) && isScribe(one))).toEqual([]);
});

test("a live writer that stands, its reply released in the middle of its stretch, is read no more, and its session ends once the stretch has settled", async () => {
  const standing = SCRIBE.replace("tools: []\n", "standing: true\ntools: []\n");
  // The lead asks the live reply, then ends its turn; the writer answers whatever it is asked.
  const { fetch, sent } = scriptedFetch((one) => {
    if (isWarm(one)) return eventStream(anthropicStream(anthropicTurn({ text: "A", usage: { input: 3, output: 1, cacheRead: 900 } })));
    if (isScribe(one)) return text("Wren reaches the quay.");
    const answered = JSON.stringify((bodyOf(one)["messages"] as unknown[]).at(-1)).includes('"tool_result"');
    return answered ? text("Done.") : tool("toolu_1", "write_reply", { brief: "Fixture brief: Wren reaches the quay.", live: true });
  });
  const s = (open = await stage({ files: { ".agents/chief.md": CHIEF, ".agents/scribe.md": standing }, fetch, answers: [] }));
  const saved = await s.harness.models.save(USER, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, KEY);
  await s.harness.models.setDefault(USER, saved.id);
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released", form: "narrator-live", reply: "Wren reaches the quay." });
  s.clock.advance(2 * SHORT);
  await s.clock.idle();
  expect(sent.filter((one) => isWarm(one) && isScribe(one))).toEqual([]);
  await s.close();

  // The same turn on the scripted model, which hears each session the harness ends: the stretch's, once, after it ended.
  const ended: { session: string; records: number }[] = [];
  const said = (await (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/scribe.md": standing },
    answers: [{ pieces: [{ call: "write_reply", args: { brief: "Fixture brief: Wren reaches the quay.", live: true }, id: "w1" }] }, { pieces: [{ text: "Wren reaches the quay." }] }, { pieces: [{ text: "Done." }] }],
    ended: (session) => ended.push({ session, records: open?.trace.records.length ?? 0 }),
  })).turn(request("t1", { lead: "chief" }))).outcome;
  expect(said).toMatchObject({ status: "released", form: "narrator-live" });
  const trace = open!.trace.records;
  const begun = trace.find((record) => record.event.kind === "agent_started" && record.agent?.definition === "scribe");
  const session = begun?.event.kind === "agent_started" ? begun.event.session : undefined;
  const settledAt = trace.findIndex((record) => record.event.kind === "agent_ended" && record.agent?.id === begun?.agent?.id);
  expect(session).toBeDefined();
  expect(settledAt).toBeGreaterThan(trace.findIndex((record) => record.event.kind === "released"));
  const of = ended.filter((one) => one.session === session);
  expect(of.length).toBeGreaterThan(0);
  expect(of.every((one) => one.records > settledAt)).toBe(true);
});
