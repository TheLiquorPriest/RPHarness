// The warm read (series 1.2's plan, its section 5.1): a request of an agent that is still at work
// when the cache's lifetime is about to end is read once more, asked for one token, shaped as the
// request was, and the agent's run is told what the read used. Timed by pi-ai's own rule, or by the
// user's margin; let go by the agent's next request; stopped by the end of its session; not made
// for an agent whose work has ended, with `calls.cacheWarm` off, or with no lifetime asked; and for
// a model that thinks to a budget, whose request cannot be replayed, none is made and the run is
// told so once. Every text is invented.

import { afterEach, expect, test } from "bun:test";
import type { Message, SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { ConnectionInput } from "../../src/contract";
import type { LayerEvent, LayerOptions } from "../../src/model";
import type { Rig, Script } from "./support";
import { anthropicStream, anthropicTurn, bodyOf, call, eventStream, rig, USER } from "./support";

const KEY = "sk-ant-api03-Ilse0123456789abcdefOkoro";
const ASK: Message[] = [
  { role: "system", content: "You narrate a harbour town.", timestamp: 1 },
  { role: "user", content: "Where is Ilse?", timestamp: 1 },
];
const claude: ConnectionInput = { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" };
/** The short lifetime Anthropic keeps a mark for, and when pi-ai's rule reads it again: nine tenths of it. */
const SHORT = 300_000;
const DUE = 270_000;

let r: Rig | undefined;
afterEach(async () => {
  await r?.done();
  r = undefined;
});

/** A script whose answers to the real calls are held until `open` is called; a warm read (one token asked) is answered at once, from the cache. */
function held(): { script: Script; open(): void } {
  const gate = Promise.withResolvers<void>();
  const script: Script = async (sent) => {
    const body = sent.body as { max_tokens?: number };
    if (body.max_tokens === 1) return eventStream(anthropicStream(anthropicTurn({ text: "A", usage: { input: 3, output: 1, cacheRead: 900 } })));
    await gate.promise;
    return eventStream(anthropicStream(anthropicTurn({ text: "At the quay." })));
  };
  return { script, open: () => gate.resolve() };
}

/** Lets what is under way run on a moment: for a check that nothing more came. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  await new Promise((done) => setTimeout(done, 5));
}

/** Waits, in real time, for what is under way to bring `holds` about: however loaded the machine, a check of what did come waits for it. */
async function until(holds: () => boolean): Promise<void> {
  for (let waited = 0; waited < 2_000 && !holds(); waited++) await new Promise((done) => setTimeout(done, 5));
}

/** A call begun on the rig, its request gone out, its run's hearing kept: `working` says whether its agent still works. */
async function begin(rigged: Rig, more: { working?: () => boolean; session?: string; effort?: "off" | "high" } = {}): Promise<{ heard: LayerEvent[]; done: Promise<unknown> }> {
  const saved = await rigged.layer.api.save(USER, claude, KEY);
  const agent = await rigged.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: more.effort ?? "off" });
  const heard: LayerEvent[] = [];
  const options: SimpleStreamOptions & LayerOptions = { sessionId: more.session ?? "agent-session-1", heard: (event) => heard.push(event), cache: { working: more.working ?? (() => true) }, ...(agent.thinkingLevel !== "off" ? { reasoning: agent.thinkingLevel } : {}) };
  const before = rigged.sent.length;
  const done = call(agent, ASK, options);
  await until(() => rigged.sent.length > before);
  return { heard, done };
}

const warms = (heard: readonly LayerEvent[]): Extract<LayerEvent, { kind: "warm" }>[] => heard.filter((event): event is Extract<LayerEvent, { kind: "warm" }> => event.kind === "warm");

test("a call that runs to within the margin of its cache's lifetime is read once more, for one token, with the request's own marks, and its run is told what the read used", async () => {
  const gate = held();
  r = rig({ script: gate.script });
  const { heard, done } = await begin(r);
  expect(r.sent).toHaveLength(1);
  // Short of the moment pi-ai's rule names, nothing more is sent.
  r.clock.advance(DUE - 1);
  await settle();
  expect(r.sent).toHaveLength(1);
  r.clock.advance(1);
  await until(() => warms(heard).length === 1);
  expect(r.sent).toHaveLength(2);
  const [first, warm] = [bodyOf(r.sent[0]), bodyOf(r.sent[1])];
  // The same request but for its one token: what the provider keys its cache on is as it was.
  expect(warm.max_tokens).toBe(1);
  const but: Record<string, unknown> = { ...warm, max_tokens: first.max_tokens };
  expect(but).toEqual(first);
  // Its model is priced (an earlier catalogue's 3, 15, 0.3 and 3.75 a million): the read is told what it cost, as pi-ai reckons it.
  const cost = { input: (3 / 1e6) * 3, output: (15 * 1) / 1e6, cacheRead: (0.3 / 1e6) * 900, cacheWrite: 0 };
  expect(warms(heard)).toEqual([{ kind: "warm", model: "claude-sonnet-4-5", usage: { input: 3, cacheRead: 900, cacheWrite: 0, output: 1 }, cost: { ...cost, total: cost.input + cost.output + cost.cacheRead + cost.cacheWrite }, ms: 0, after: DUE }]);
  // One read for the request: the lifetime passing again reads nothing more.
  r.clock.advance(SHORT);
  await settle();
  expect(r.sent).toHaveLength(2);
  gate.open();
  await done;
});

test("the user's margin times the read in place of pi-ai's rule", async () => {
  const gate = held();
  r = rig({ script: gate.script, global: "calls:\n  cacheWarmMarginSeconds: 60\n" });
  const { heard, done } = await begin(r);
  r.clock.advance(SHORT - 60_000 - 1);
  await settle();
  expect(r.sent).toHaveLength(1);
  r.clock.advance(1);
  await until(() => warms(heard).length === 1);
  expect(warms(heard).map((event) => event.after)).toEqual([SHORT - 60_000]);
  gate.open();
  await done;
});

test("an agent whose work has ended by then is read no more, and neither is one with `calls.cacheWarm` off or with no lifetime asked", async () => {
  for (const [global, working] of [
    ["", false],
    ["calls:\n  cacheWarm: false\n", true],
    ["calls:\n  cacheRetention: none\n", true],
  ] as const) {
    const gate = held();
    const made = rig({ script: gate.script, global });
    r = made;
    const { heard, done } = await begin(made, { working: () => working });
    made.clock.advance(SHORT);
    await settle();
    expect({ global, sent: made.sent.length, warms: warms(heard).length }).toEqual({ global, sent: 1, warms: 0 });
    gate.open();
    await done;
    await made.done();
  }
  r = undefined;
});

test("the agent's next request lets go of the read due for the one before it, and the end of its session of the one due for that", async () => {
  const gate = held();
  r = rig({ script: gate.script });
  const one = await begin(r);
  r.clock.advance(DUE - 10_000);
  await settle();
  // Its next request, in the same session: a read is due for it alone, from when it went out.
  const two = await begin(r);
  expect(r.sent).toHaveLength(2);
  r.clock.advance(10_000);
  await settle();
  expect(r.sent).toHaveLength(2);
  // The session ends before that one is due.
  r.layer.ended(USER, "agent-session-1");
  r.clock.advance(SHORT);
  await settle();
  expect(r.sent).toHaveLength(2);
  expect([...warms(one.heard), ...warms(two.heard)]).toEqual([]);
  gate.open();
  await Promise.all([one.done, two.done]);
});

test("a model that thinks to a budget cannot be replayed with one token: no read is made, and the run is told so once for the session", async () => {
  const gate = held();
  r = rig({ script: gate.script });
  const one = await begin(r, { effort: "high" });
  const two = await begin(r, { effort: "high" });
  r.clock.advance(SHORT);
  await settle();
  expect(r.sent).toHaveLength(2);
  expect([...one.heard, ...two.heard].filter((event) => event.kind === "warm_unmade")).toEqual([{ kind: "warm_unmade", why: "unreplayable" }]);
  gate.open();
  await Promise.all([one.done, two.done]);
});
