// A start that goes on from earlier work is started, and its first request weighed as it is about
// to go, once its run's point did what it does before any request (§10.5), on the stage's compaction
// as shipped (a window of 64,000 less a reserve of 16,384: a room of 47,616). Where its run sums the
// older work up first, the request goes out within its room. Where nothing older stands than what is
// kept whole, or the compaction part is empty, nothing is summed up: the request is past its room and
// is not sent, the start ends refused and its caller is told the sizes, and no request past the room
// reaches the model. So for a kept helper continued, a helper gone on with, a job that goes on, a
// standing session's next piece (whose words go back to its inbox) and a talk's agent. Every text is
// invented.
import { expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { RunScope } from "../../src/contract";
import { promptTokens } from "../../src/model/tokens";
import type { Answer, RecordedRequest, Reply } from "../../src/testing/rig";
import { CHAT, gate, request, said, type Stage, stage, textOf, USER, WatchedSink } from "./support";

const ROOM = 64_000 - 16_384;
/** An answer of about `tokens` tokens, at the stage's 3.2 characters a token. */
const words = (tokens: number): string => "Fixture ruling: the rope holds, the knot slips, the ledge is wet. ".repeat(Math.ceil((tokens * 3.2) / 66));

/** A request's size as it was received, by the one count. */
const size = (r: RecordedRequest): number => promptTokens(r.messages as Message[], 3.2, 1_372);
/** Whose request it is: its system message, which opens with its definition's words. */
const whose = (r: RecordedRequest): string => r.messages.filter((message) => message.role === "system").map(textOf).join("\n");
/** A summary's call: the only one sent no tools, every agent here having one. */
const summarizing = (r: RecordedRequest): boolean => r.tools.length === 0;
/** Every word an agent of the stage was sent, the callers' told sizes among them. */
const sent = (s: Stage): string => s.model.requests.flatMap((r) => r.messages.map(textOf)).join("\n");
const SUMMARY: Reply = { pieces: [{ text: "Fixture summary of the work so far." }] };

/** Waits until `holds` does, the stage's clock let run between looks. */
async function until(s: Stage, holds: () => Promise<boolean> | boolean): Promise<void> {
  for (let tries = 0; tries < 400; tries += 1) {
    if (await holds()) return;
    await s.clock.idle();
    await Bun.sleep(5);
  }
  throw new Error("It never came to hold.");
}

/** The requests `name`'s agent was sent, its summaries' calls apart. */
function asked(s: Stage, name: string): RecordedRequest[] {
  return s.model.requests.filter((r) => whose(r).includes(`Fixture ${name}:`) && !summarizing(r));
}

/** That `name`'s agent went on from work its run summed up first: its run's work was compacted, and every request it was sent fits its room. */
function summedUp(s: Stage, name: string): void {
  expect(s.trace.of("compacted").some((record) => record.agent?.definition === name && record.event.of === "run")).toBe(true);
  expect(asked(s, name).every((r) => size(r) <= ROOM)).toBe(true);
}

/** That no request past the room reached the model, whoever's. */
function nothingPast(s: Stage): void {
  expect(s.model.requests.map(size).filter((tokens) => tokens > ROOM)).toEqual([]);
}

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [delegate, agent_message]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\ntools: [todo]\n---\nFixture gm: you rule on what is tried.\n";

/** A kept helper given `answers`, one a message, and continued once more; `files` over the stage's. */
async function continued(answers: readonly string[], files: Record<string, string> = {}): Promise<Stage> {
  let gm = 0;
  const route: Answer = (r) => {
    if (summarizing(r)) return SUMMARY;
    if (whose(r).includes("Fixture gm:")) return { pieces: [{ text: answers[gm++] ?? "Fixture: noted." }] };
    const told = r.messages.filter((message) => message.role === "toolResult").length;
    if (told === 0) return { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the jump.", keep: true }, id: "d-1" }] };
    if (told <= answers.length) return { pieces: [{ call: "agent_message", args: { agent: "gm-1", message: `Fixture: and then (${told})?` }, id: `m-${told}` }] };
    return { pieces: [{ text: "<reply>Noted.</reply>" }] };
  };
  const s = await stage({ files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ...files }, answers: Array.from({ length: 12 }, () => route) });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  return s;
}

test("a kept helper continued from work its run will sum up starts, and its request fits its room", async () => {
  const s = await continued([words(26_000), words(26_000)]);
  expect(asked(s, "gm")).toHaveLength(3);
  summedUp(s, "gm");
  expect(sent(s)).not.toContain("gm was not started");
});

test("a kept helper continued from one answer past its room, which nothing older stands to be summed up with, is not started, and its lead is told the sizes", async () => {
  const s = await continued([words(50_000)]);
  expect(asked(s, "gm")).toHaveLength(1);
  nothingPast(s);
  expect(sent(s)).toMatch(/gm was not started: what it is given is \d+ tokens, and its model has room for 47616\./);
});

test("a kept helper continued from work past its room, where the compaction part is empty and nothing can be summed up, is not started, and its lead is told the sizes", async () => {
  const s = await continued([words(26_000), words(26_000)], { ".prompts/compaction.md": "" });
  expect(asked(s, "gm")).toHaveLength(2);
  nothingPast(s);
  expect(sent(s)).toMatch(/gm was not started: what it is given is \d+ tokens, and its model has room for 47616\./);
});

test("a kept helper refused for its caller's message past its room is left as it stood: the caller's next, smaller message is weighed on its own and reaches it", async () => {
  // Its own answer of some 40,000 tokens, then a message of some 10,000: together past its room, with nothing older than its answer to sum up.
  const TALE = `Fixture: the whole tale. ${words(10_000)}`;
  let gm = 0;
  const route: Answer = (r) => {
    if (summarizing(r)) return SUMMARY;
    if (whose(r).includes("Fixture gm:")) return { pieces: [{ text: gm++ === 0 ? words(40_000) : "Fixture: noted." }] };
    const told = r.messages.filter((message) => message.role === "toolResult").length;
    if (told === 0) return { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the jump.", keep: true }, id: "d-1" }] };
    if (told === 1) return { pieces: [{ call: "agent_message", args: { agent: "gm-1", message: TALE }, id: "m-1" }] };
    if (told === 2) return { pieces: [{ call: "agent_message", args: { agent: "gm-1", message: "Fixture: and the rope?" }, id: "m-2" }] };
    return { pieces: [{ text: "<reply>Noted.</reply>" }] };
  };
  const s = await stage({ files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM }, answers: Array.from({ length: 12 }, () => route) });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  // Refused with the sizes, once; the lead, whose own request holds the long message it wrote, has no room left for that answer and reads it cut to nothing (a matter of the lead's own room, not of this start).
  expect(s.logged.filter((line) => line.message === "A sub-agent was not started: what it starts with would not fit its model." && line.fields?.["agent"] === "gm-1")).toHaveLength(1);
  // Its brief, then its work and the smaller message alone: the refused one is no part of its work.
  const asks = asked(s, "gm");
  expect(asks).toHaveLength(2);
  nothingPast(s);
  const last = asks.at(-1)!.messages.map(textOf).join("\n");
  expect(last).toContain("Fixture: and the rope?");
  expect(last).not.toContain("Fixture: the whole tale.");
});

const WARDEN = "---\nname: warden\ndescription: Fixture lead.\nmodel: default\ntools: [delegate]\n---\nFixture warden: you run the turn.\n";
const SCOUT = "---\nname: scout\ndescription: Fixture scout.\nmodel: default\ntools: [world_query]\n---\nFixture scout: you walk the halls.\n";

/** A helper whose `answers` each end in a look, the last held until its turn is stopped, then gone on with. */
async function goneOn(answers: readonly string[]): Promise<Stage> {
  const held = gate();
  let looks = 0;
  let asks = 0;
  const route: Answer = (r) => {
    if (summarizing(r)) return SUMMARY;
    if (whose(r).includes("Fixture scout:")) {
      const n = asks++;
      return n < answers.length ? { pieces: [{ text: answers[n]! }, { call: "world_query", args: {}, id: `q-${n + 1}` }] } : { pieces: [{ text: "The hall is north." }] };
    }
    return r.messages.some((message) => message.role === "toolResult") ? { pieces: [{ text: "<reply>The hall is north.</reply>" }] } : { pieces: [{ call: "delegate", args: { agent: "scout", brief: "Find the hall." }, id: "d-1" }] };
  };
  const tools = { world_query: { tier: "read" as const, lane: "engine", description: "Fixture: reads the world.", run: async () => ((looks += 1) < answers.length ? said("A hall.") : (await held.opened, said("never"))) } };
  const s = await stage({ tools, files: { ".agents/warden.md": WARDEN, ".agents/scout.md": SCOUT }, answers: Array.from({ length: 12 }, () => route) });
  const stop = new AbortController();
  const turn = s.turn(request("t1", { lead: "warden" }), new WatchedSink(s.clock), stop.signal);
  await s.trace.seen(() => s.trace.of("tool_started").filter((record) => record.agent?.definition === "scout").length === answers.length);
  stop.abort();
  expect((await turn).outcome.status).toBe("stopped");
  held.open();
  await s.turn(request("t1", { lead: "warden", resume: {} }));
  return s;
}

test("a helper gone on with from work its run will sum up starts again, and its request fits its room", async () => {
  const s = await goneOn([words(26_000), words(26_000)]);
  expect(asked(s, "scout")).toHaveLength(3);
  summedUp(s, "scout");
  expect(sent(s)).toContain("The hall is north.");
  expect(sent(s)).not.toContain("could not go on");
  expect(sent(s)).not.toContain("scout was not started");
});

test("a helper gone on with from one answer past its room is not started again, and its lead is told the sizes", async () => {
  const s = await goneOn([words(50_000)]);
  expect(asked(s, "scout")).toHaveLength(1);
  nothingPast(s);
  expect(sent(s)).toMatch(/scout was not started: what it is given is \d+ tokens, and its model has room for 47616\./);
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you count what you are asked to count.\n";

/** A job of one call at a time whose `answers` each end in a call, carried on by one call after each, and by two (a summary's and its answer) the last time. */
async function carried(answers: readonly string[]): Promise<{ s: Stage; id: string }> {
  let asks = 0;
  const route: Answer = (r) => {
    if (summarizing(r)) return SUMMARY;
    const n = asks++;
    return n < answers.length ? { pieces: [{ text: answers[n]! }, { call: "todo", args: { items: [{ text: "count the bells", done: false }] }, id: `c-${n + 1}` }] } : { pieces: [{ text: "Seven bells." }] };
  };
  const s = await stage({ files: { ".agents/keeper.md": KEEPER }, answers: Array.from({ length: 12 }, () => route) });
  const ended = (count: number) => s.trace.seen(() => s.trace.of("job").filter((record) => record.event.job.state === "done" || record.event.job.state === "failed").length >= count);
  const job = await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Count the bells.", limits: { calls: 1 } });
  if ("refused" in job) throw new Error(`The start was refused: ${JSON.stringify(job)}`);
  await ended(1);
  for (let n = 1; n <= answers.length; n += 1) {
    const again = await s.harness.jobs.carryOn(USER, job.id, { calls: n < answers.length ? 1 : 2 });
    if ("refused" in again) throw new Error(`Carrying on was refused: ${JSON.stringify(again)}`);
    await ended(n + 1);
  }
  return { s, id: job.id };
}

test("a job that goes on from work its run will sum up starts, and its request fits its room", async () => {
  const { s, id } = await carried([words(26_000), words(26_000)]);
  expect(await s.harness.jobs.get(USER, id)).toMatchObject({ state: "done", report: "Seven bells." });
  summedUp(s, "keeper");
});

test("a job that goes on from one answer past its room is not started, and ends failed with the sizes", async () => {
  const { s, id } = await carried([words(50_000)]);
  expect(asked(s, "keeper")).toHaveLength(1);
  nothingPast(s);
  // Its record says it failed, its report the last answer its agent gave; the log holds the sizes.
  expect(await s.harness.jobs.get(USER, id)).toMatchObject({ state: "failed", report: expect.stringMatching(/^Fixture ruling:/) });
  expect(JSON.stringify(s.logged)).toMatch(/keeper was not started: what it is given is \d+ tokens, and its model has room for 47616\./);
});

const WATCH = "---\nname: watch\ndescription: Fixture watch.\nmodel: default\nstanding: true\ntools: [todo]\n---\nFixture watch: you keep your post.\n";

/** A standing session woken by the user once for each of `answers`, then once more. */
async function pieces(answers: readonly string[]): Promise<Stage> {
  let piece = 0;
  const route: Answer = (r) => (summarizing(r) ? SUMMARY : { pieces: [{ text: answers[piece++] ?? "Fixture: all is quiet." }] });
  const s = await stage({ durable: true, files: { ".agents/watch.md": WATCH }, answers: Array.from({ length: 12 }, () => route) });
  const view = async () => (await s.harness.sessions.standing(USER, CHAT)).find((one) => one.key === "watch");
  for (let n = 1; n <= answers.length + 1; n += 1) {
    expect(await s.harness.live.tell(USER, CHAT, "@watch", `Fixture words: the ${n}th bell.`)).toBe("woken");
    await until(s, async () => {
      const now = await view();
      return now?.state === "idle" && now.stretches >= n;
    });
  }
  return s;
}

test("a standing session's next piece that goes on from work its run will sum up works, and its request fits its room", async () => {
  const s = await pieces([words(26_000), words(26_000)]);
  expect((await s.harness.sessions.standing(USER, CHAT)).find((one) => one.key === "watch")).toMatchObject({ last: { status: "done" } });
  summedUp(s, "watch");
});

test("a standing session's next piece that goes on from one answer past its room is not started, fails with the sizes, and its words wait in its inbox for its next piece, which hears them once", async () => {
  const s = await pieces([words(50_000)]);
  expect(asked(s, "watch")).toHaveLength(1);
  nothingPast(s);
  const view = async () => (await s.harness.sessions.standing(USER, CHAT)).find((one) => one.key === "watch");
  const refused = await view();
  expect(refused?.last?.status).toBe("failed");
  expect(JSON.stringify(refused?.last)).toMatch(/watch was not started: what it is given is \d+ tokens, and its model has room for 47616\./);
  expect(refused?.waiting).toEqual({ words: 1, payloads: 0 });
  // With room enough, its next piece hears the words the refused one took, once, and the new ones.
  await Bun.write(`${s.dir}/files/config.yml`, "compaction:\n  reserveTokens: 1000\n");
  expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words: the last bell.")).toBe("woken");
  await until(s, async () => (await view())?.last?.status === "done");
  const next = asked(s, "watch").at(-1)!.messages.map(textOf).join("\n");
  expect(next.split("Fixture words: the 2th bell.").length - 1).toBe(1);
  expect(next).toContain("Fixture words: the last bell.");
});

const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };

/** A talk whose agent gives `answers`, one a message, and is written to once more; what the last message's sink was told. */
async function talked(answers: readonly string[]): Promise<{ s: Stage; last: WatchedSink }> {
  let said = 0;
  const route: Answer = (r) => (summarizing(r) ? SUMMARY : { pieces: [{ text: answers[said++] ?? "Fixture: three nights, all logged." }] });
  const s = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: Array.from({ length: 12 }, () => route) });
  let last = new WatchedSink();
  for (let n = 1; n <= answers.length + 1; n += 1) {
    last = new WatchedSink();
    await s.harness.talk!(THREAD, "keeper", `Fixture: and the ${n}th night?`, last);
  }
  return { s, last };
}

test("a talk's agent that goes on from work its run will sum up answers, and its request fits its room", async () => {
  const { s, last } = await talked([words(26_000), words(26_000)]);
  expect(last.text).toBe("Fixture: three nights, all logged.");
  summedUp(s, "keeper");
});

test("a talk's agent that goes on from one answer past its room is not started, and the talk is told the sizes", async () => {
  const { s, last } = await talked([words(50_000)]);
  expect(asked(s, "keeper")).toHaveLength(1);
  nothingPast(s);
  expect(JSON.stringify(last.errors)).toMatch(/keeper was not started: what it is given is \d+ tokens, and its model has room for 47616\./);
});

test("a talk's agent refused for a message past its room is left as it stood: the message stays the thread's, read as not sent with the sizes, and the next, smaller message is weighed on its own and answered", async () => {
  const s = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: Array.from({ length: 12 }, () => (r: RecordedRequest) => (summarizing(r) ? SUMMARY : { pieces: [{ text: "Fixture: three nights, all logged." }] })) });
  const LOG = `Fixture: the whole log. ${words(50_000)}`;
  await s.harness.talk!(THREAD, "keeper", "Fixture: was the lamp lit?", new WatchedSink());
  const refused = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", LOG, refused);
  expect(JSON.stringify(refused.errors)).toMatch(/keeper was not started: what it is given is \d+ tokens, and its model has room for 47616\./);
  // The thread keeps it as it was given, read as not sent, with the sizes, and as no run's to answer.
  const read = async () => (await s.harness.talks!.read(THREAD)).entries.filter((entry) => entry.kind === "user");
  const notSent = (await read()).at(-1)!;
  expect(notSent.kind === "user" ? [notSent.text === LOG, notSent.tooLarge?.room, (notSent.tooLarge?.size ?? 0) > 47616, notSent.unanswered] : []).toEqual([true, 47616, true, undefined]);
  const next = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: how many nights?", next);
  expect(next.text).toBe("Fixture: three nights, all logged.");
  nothingPast(s);
  const last = asked(s, "keeper").at(-1)!.messages.map(textOf).join("\n");
  expect(last).toContain("Fixture: was the lamp lit?");
  expect(last).toContain("Fixture: how many nights?");
  expect(last).not.toContain("Fixture: the whole log.");
  // Still the thread's, where it was given, after the answer to the next.
  expect((await read()).map((entry) => (entry.kind === "user" ? [entry.text.slice(0, 26), entry.tooLarge !== undefined] : []))).toEqual([["Fixture: was the lamp lit?", false], [LOG.slice(0, 26), true], ["Fixture: how many nights?", false]]);
});
