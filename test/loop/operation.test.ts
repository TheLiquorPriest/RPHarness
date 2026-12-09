// What each agent's calls are for, and what each call asked of its provider's cache (series 1.2's
// plan, its section 4): an agent's start record says its operation, the purpose it was started
// for, what it was handed and its model's API; a lead's turn, a sub-agent, the writer, a judge, a
// compaction and the save before it, and a job's agent each say their own, and the run's usage is
// split by them. Each call's end says what it asked of the cache, and a call that read nothing
// though its agent had sent the same front before is cold: lapsed when more time passed since its
// last request than the lifetime asked, else changed. Everything here is invented.
import { afterEach, describe, expect, test } from "bun:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { AgentRef, CacheLifetime, CacheMark, Usage } from "../../src/contract";
import { AgentRunner, type LoopTool, RunTrace } from "../../src/loop";
import type { LayerOptions } from "../../src/model/source";
import { type Answer, FakeClock, scriptedModel } from "../../src/testing/rig";
import { request, type Stage, stage, textOf, USER } from "../harness/support";
import { jobOf } from "../jobs/support";
import { play, played, S1, SAVE, SAVE_RULE, said as answer, turn } from "../sessions/support";
import { replyMissing, rigAgent, said, scope, seated, terms, texts, tool, TraceRecorder, user } from "./support";

const gm: AgentRef = { id: "gm-1", definition: "gm", parent: "lead" };

describe("an agent's start record", () => {
  test("says what its calls are for, the purpose it was started for, each item it was handed with its size and who chose it, and its model's API", async () => {
    const { runner, recorder } = await rigAgent(gm, [{ pieces: [{ text: "Ruled." }] }], { operation: "sub", purpose: "ruling" });
    const sent = [{ name: "file:persistent-workspace/scene.md", tokens: 12, from: "caller" as const }];
    await runner.start({ messages: [user("Rule on the jump.")] }, { given: ["file:persistent-workspace/scene.md"], sent }).done;
    expect(recorder.of("agent_started")[0]?.event).toMatchObject({ operation: "sub", for: "ruling", given: ["file:persistent-workspace/scene.md"], sent, api: "scripted" });
    // A runner made bare says no operation and no purpose.
    const bare = await rigAgent(gm, [{ pieces: [{ text: "Ruled." }] }]);
    await bare.runner.start({ messages: [user("Rule on the jump.")] }).done;
    const event = bare.recorder.of("agent_started")[0]?.event;
    expect([event?.operation, event?.for, event?.api]).toEqual([undefined, undefined, "scripted"]);
  });

  test("its own work by part: what it was started from is its brief, then what it said and thought, and a rule's text its rules put before it", async () => {
    const rule = "Fixture rule: the reply is still owed.";
    const { runner, recorder } = await rigAgent(gm, [{ pieces: [{ thinking: "Hmm." }, { text: "Quiet." }] }, { pieces: [{ text: "Still quiet." }] }], { runEnd: replyMissing(() => false, rule) });
    await runner.start({ messages: [user("Look around.")] }).done;
    const [first, second] = recorder.of("call_started").map((record) => record.event.parts ?? []);
    expect(first).toEqual([{ part: "brief", chars: "Look around.".length, tokens: Math.ceil("Look around.".length / terms.charsPerToken) }]);
    expect(second?.map(({ part, chars }) => [part, chars])).toEqual([
      ["brief", "Look around.".length],
      ["thinking", "Hmm.".length],
      ["said", "Quiet.".length],
      ["rule", rule.length],
    ]);
  });
});

/** An agent on a scripted model whose stream function tells its run, as the model layer does, what each request asked of the cache as it goes out. */
async function cached(answers: readonly Answer[], asked: CacheLifetime, lifetime: number | undefined, clock: FakeClock, tools: LoopTool[]): Promise<{ runner: AgentRunner; recorder: TraceRecorder }> {
  const recorder = new TraceRecorder();
  const scripted = scriptedModel(answers, { clock });
  const streamFn: StreamFn = (model, context, options) => {
    const layered = options as (SimpleStreamOptions & LayerOptions) | undefined;
    layered?.heard?.({ kind: "cache", asked, marks: asked === "none" ? [] : [{ at: "system", index: 0, lifetime: "short" }], ...(lifetime !== undefined ? { lifetime } : {}) });
    return scripted.streamFn(model, context, options);
  };
  const runner = new AgentRunner({ loop: await seated(), agent: gm, trace: new RunTrace(recorder, scope, "run-1", clock), model: scripted.model, streamFn, connection: "connection-a", session: "session-a", texts, terms, tools });
  return { runner, recorder };
}

describe("what a call asked of the cache", () => {
  /** Two calls of one agent `gap` apart, the second reading `read` from the cache: its calls' ends, and the second call's start. */
  async function twoCalls(asked: CacheLifetime, gap: number, read: number): Promise<{ ended: TraceRecorder; sinceLast: number | undefined }> {
    const clock = new FakeClock(5_000);
    const wait = tool("wait", async () => {
      await clock.sleep(gap);
      return said("Waited.");
    });
    const { runner, recorder } = await cached([{ pieces: [{ call: "wait" }], usage: { input: 100, cacheWrite: 1_000, output: 5 } }, { pieces: [{ text: "Done." }], usage: { input: 1_100 - read, cacheRead: read, output: 5 } }], asked, 300_000, clock, [wait]);
    await clock.settle(runner.start({ messages: [user("Wait, then answer.")] }).done);
    return { ended: recorder, sinceLast: recorder.of("call_started")[1]?.event.sinceLast };
  }

  test("each call's end says the lifetime asked and the marks placed; the first is never cold", async () => {
    const { ended, sinceLast } = await twoCalls("short", 1_000, 900);
    const marks: CacheMark[] = [{ at: "system", index: 0, lifetime: "short" }];
    // The second read 900 of the 1,000 the first wrote: a miss in part, on a model no price is known for, so of no cost told.
    expect(ended.of("call_ended").map((record) => record.event.cache)).toEqual([
      { asked: "short", marks },
      { asked: "short", marks, expected: 1_000, missed: 100 },
    ]);
    expect(ended.of("call_started")[0]?.event.sinceLast).toBeUndefined();
    expect(sinceLast).toBe(1_000);
  });

  test("a second call that reads nothing though the front is unchanged is cold: lapsed past the lifetime its last request asked, else changed", async () => {
    const lapsed = await twoCalls("short", 300_001, 0);
    expect(lapsed.ended.of("call_ended")[1]?.event.cache).toMatchObject({ asked: "short", cold: true, cause: "lapsed" });
    expect(lapsed.sinceLast).toBe(300_001);
    const changed = await twoCalls("short", 1_000, 0);
    expect(changed.ended.of("call_ended")[1]?.event.cache).toMatchObject({ asked: "short", cold: true, cause: "changed" });
    // Asked to keep nothing, reading nothing is no lapse and no change.
    const none = await twoCalls("none", 1_000, 0);
    expect(none.ended.of("call_ended").map((record) => record.event.cache)).toEqual([{ asked: "none" }, { asked: "none" }]);
  });
});

const SCRIBE = "---\nname: scribe\ndescription: Fixture lead that hands the reply to a writer.\nmodel: default\ntools: [delegate, write_reply, reply_release]\ngiven: [prompt:*]\nwriter: narrator\n---\nFixture scribe: you run the turn.\n";
const NARRATOR = "---\nname: narrator\ndescription: Fixture writer.\nmodel: default\ngiven: [prompt:*, brief]\n---\nFixture narrator: tell what you are briefed to tell.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\n---\nFixture GM: rule on what you are asked.\n";
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you count what you are asked to count.\n";
const QUESTION = "Does it promise a reward?";
const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [todo]\ngiven:\n  - briefing\n---\nFixture lead: you run the turn.\n";
const RULE = `---\ndescription: Fixture - a reward promised.\nagents: [lead]\nscope: [text]\nquestion: ${QUESTION}\ninterrupt: always\njudge: fixture-judge\n---\nFixture rule: no reward is promised here.\n`;

const used = (calls: number, input: number, output: number): Usage => ({ calls, input, cacheRead: 0, cacheWrite: 0, output });

/** The run's usage split by operation, as the harness answers it for `run`. */
async function split(s: Stage, run: string): Promise<{ operation: string; usage: Usage }[] | undefined> {
  return (await s.harness.usage.run(USER, run))?.operations;
}

describe("each place an agent is made says its operation, and the run's usage is split by them", () => {
  let open: Stage | undefined;
  afterEach(async () => {
    await open?.close();
    open = undefined;
  });

  test("a lead's turn, the sub-agent it starts and the writer it hands the reply to", async () => {
    const s = (open = await stage({
      files: { ".agents/scribe.md": SCRIBE, ".agents/narrator.md": NARRATOR, ".agents/gm.md": GM },
      answers: [
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the jump." }, id: "d-1" }], usage: { input: 1_000, output: 10 } },
        { pieces: [{ text: "The jump fails." }], usage: { input: 200, output: 5 } },
        { pieces: [{ call: "write_reply", args: { brief: "Tell the fall." }, id: "w-1" }], usage: { input: 1_100, output: 10 } },
        { pieces: [{ text: "She falls short of the far ledge." }], usage: { input: 300, output: 8 } },
        { pieces: [{ call: "reply_release", args: {}, id: "r-1" }], usage: { input: 1_200, output: 4 } },
        { pieces: [{ text: "Done." }], usage: { input: 1_300, output: 2 } },
      ],
    }));
    expect((await s.turn(request("t1", { lead: "scribe" }))).outcome.status).toBe("released");
    expect(s.trace.of("agent_started").map((record) => [record.agent?.definition, record.event.operation])).toEqual([
      ["scribe", "lead"],
      ["gm", "sub"],
      ["narrator", "writer"],
    ]);
    // In the order each one's first agent ended: the sub-agent, the writer, the lead.
    expect(await split(s, s.trace.of("run_started")[0]!.run)).toEqual([
      { operation: "sub", usage: used(1, 200, 5) },
      { operation: "writer", usage: used(1, 300, 8) },
      { operation: "lead", usage: used(4, 4_600, 26) },
    ]);
  });

  test("a judge, asked about each of the lead's messages", async () => {
    const judging = (req: { messages: readonly { content: unknown }[] }): boolean => req.messages.some((message) => textOf(message).includes(QUESTION));
    const lead = [
      { pieces: [{ text: "A reward awaits whoever climbs." }, { call: "todo", args: { items: [{ text: "climb the tower" }] } }], usage: { input: 500, output: 9 } },
      { pieces: [{ text: "<reply>The tower waits.</reply>" }], usage: { input: 600, output: 6 } },
    ];
    // A no fires nothing, so the question is put about the lead's reply too.
    const judge = [
      { pieces: [{ text: "No." }], usage: { input: 50, output: 1 } },
      { pieces: [{ text: "No." }], usage: { input: 60, output: 1 } },
    ];
    const route: Answer = (req) => {
      const next = (judging(req) ? judge : lead).shift();
      if (next === undefined) throw new Error("The fixture has no answer left for this call.");
      return next;
    };
    const s = (open = await stage({ files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": RULE }, answers: [route, route, route, route] }));
    expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
    expect(s.trace.of("agent_started").map((record) => [record.agent?.definition, record.event.operation])).toEqual([
      ["lead", "lead"],
      ["lead", "judge"],
      ["lead", "judge"],
    ]);
    expect(await split(s, s.trace.of("run_started")[0]!.run)).toEqual([
      { operation: "judge", usage: used(2, 110, 2) },
      { operation: "lead", usage: used(2, 1_100, 15) },
    ]);
  });

  test("a compaction, and the save before it", async () => {
    const s = (open = await stage({
      config: "compaction:\n  keepTurns: 2\n",
      files: { [SAVE_RULE]: SAVE },
      answers: [played(1), played(2), played(3), answer("Fixture: saved what should last."), answer("Fixture summary."), played(4)],
    }));
    await play(s, ["t1", "t2", "t3"]);
    await s.harness.sessions!.compact(S1);
    expect((await s.turn(turn("t4", { parent: "t3" }))).outcome.status).toBe("released");
    const fourth = s.trace.of("run_started").find((record) => record.scope.turn === "t4")!.run;
    const started = s.trace.of("agent_started").filter((record) => record.run === fourth);
    expect(started.map((record) => record.event.operation)).toEqual(["save", "compaction", "lead"]);
    expect((await split(s, fourth))?.map(({ operation, usage }) => [operation, usage.calls])).toEqual([
      ["save", 1],
      ["compaction", 1],
      ["lead", 1],
    ]);
  });

  test("a job's agent, with its job's kind as the purpose it was started for", async () => {
    const s = (open = await stage({ files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ text: "Counted seven." }], usage: { input: 100, output: 20 } }] }));
    const job = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: "Count the bells in the tower." }));
    await s.trace.seen((record) => record.event.kind === "job" && record.event.job.id === job.id && record.event.job.state === "done");
    expect(s.trace.of("agent_started").map((record) => [record.event.operation, record.event.for])).toEqual([["job", "keeper"]]);
    expect(await split(s, job.id)).toEqual([{ operation: "job", usage: used(1, 100, 20) }]);
  });
});
