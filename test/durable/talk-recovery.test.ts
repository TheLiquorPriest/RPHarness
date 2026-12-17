// Stock 5.05. Two process cuts, one surviving conversation, and an already
// admitted user message behind two reporter replies. All data is invented.
import { expect, spyOn, test } from "bun:test";
import { InboxDoc, type ConversationId } from "@earendil-works/pi-durable";
import { localScope } from "../../src";
import { Seat } from "../../src/durable/seat";
import { type RecordedRequest, type Reply } from "../../src/testing/rig";
import { CHAT, gate, type HostToolFixture, stage, USER, WatchedSink } from "../harness/support";
import { all, ended, until, whose } from "../standing/support";

const scope = { user: USER, chat: CHAT, session: "lanterns" };
const names = ["east", "west", "north"];
const reads = ["docs_search", "gm_read", "orgs_who_may"];
const files = {
  ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [task, tool_use, tool_search]\n---\nFixture keeper: check the lamps.\n",
  ".agents/scribe.md": "---\nname: scribe\ndescription: Fixture scribe.\nmodel: default\ntools: [tool_use, tool_search]\n---\nFixture scribe: inspect the lamp.\n",
};

for (const mode of ["finish", "stop", "reopen", "limit", "retry"]) test(`startup claims the surviving listener across an unclaimed opening (${mode})`, async () => {
  let parent = 0, complete = false, recut = mode === "reopen";
  const claimed = Promise.withResolvers<void>();
  const asked: string[] = [], started: string[] = [], checked: string[] = [];
  const delivered = gate(), held = gate();
  const answer = (r: RecordedRequest): Reply => {
    if (whose(r).includes("Fixture scribe:")) {
      const lamp = names.find(n => all(r).includes("Examine the " + n))!;
      asked.push(lamp);
      if (lamp !== "north") return { pieces: [{ hold: delivered }, { text: lamp + " is bright" }] };
      if (!complete) return { pieces: reads.map(name => ({ call: "tool_use", args: { name, args: {} }, id: name })) };
      return { pieces: [{ text: "north is dim" }] };
    }
    if (++parent === 1) return { pieces: [{ call: "task", args: {
      agent: "scribe", wait: false, pieces: names.map(name => ({ name, brief: "Examine the " + name })),
    }, id: "launch" }] };
    if (parent === 2) return { pieces: [{ call: "tool_use", args: { name: "listen", args: { until: names } }, id: "wait" }] };
    return { pieces: [{ hold: held }, { text: "Found the lamps." }] };
  };
  const reader = (name: string): HostToolFixture => ({
    tier: "read", description: "Check a lamp.", parallel: true, replay: "safe",
    run: async () => {
      if (!complete) {
        started.push(name);
        return new Promise(() => {});
      }
      if (recut) {
        claimed.resolve();
        return new Promise(() => {});
      }
      checked.push(name);
      return { content: [{ type: "text", text: "Light." }] };
    },
  });
  const s = await stage({ durable: true, config: (mode === "limit" || mode === "retry") ? "durable:\n  restartLimit: 1\n" : "", files, tools: Object.fromEntries(reads.map(n => [n, reader(n)])), answers: Array(16).fill(answer) });
  let seat: Seat | undefined, conversation: ConversationId;
  const give = Seat.prototype.give;
  const observe = spyOn(Seat.prototype, "give").mockImplementation(function (this: Seat, ...args: Parameters<typeof give>) {
    seat = this;
    conversation = args[0];
    return give.apply(this, args);
  });
  const settle = spyOn(Seat.prototype, "settleParked");
  try {
    const first = s.harness.talk!(scope, "keeper", "Check the lamps.", new WatchedSink());
    await until(s, async () => {
      if (parent > 2) throw new Error("The listener did not park.");
      return !!seat && started.length === reads.length && (await seat.parkedTasks(conversation, seat.own)).some(t => t.callId === "wait/found");
    });
    expect(started.sort()).toEqual([...reads].sort());
    delivered.open();
    const mail = async () => (await seat!.harness.snapshot(InboxDoc, conversation, seat!.own))!.items.map(i => i.entry?.kind);
    await until(s, async () => (await mail()).length === 2 &&
      (await seat!.activeHelpers()).length === 1 && (await seat!.harness.inspect(seat!.own)).tasks.some(t =>
        t.record.conversationId === conversation && t.record.kind === "pi.tool" && t.record.state.status === "sleeping"));
    expect(await mail()).toEqual(["rph.said", "rph.said"]);
    const run = s.trace.of("run_started")[0]!.run;
    const bound = localScope(s.env.id, scope);
    const page = await s.harness.watches!.tracePage!({ scope: bound, run, generation: bound.generation }, {});
    expect(page.items.find(i => i.kind === "call_started")?.work).toMatchObject({ kind: "call_started" });
    expect(page.items.find(i => i.kind === "tool_started" && i.callId === "launch")).toMatchObject({
      invocation: null, work: { operation: "task", tool: "task" },
    });
    expect(JSON.stringify(page.items.map(i => i.work))).not.toContain("Examine the");
    await s.restart(true);
    await first;
    const sink = new WatchedSink();
    const recover = (id = run, current = true) => s.harness.talks!.recover!(scope, id, "keeper", sink, () => current);
    await recover();
    expect(s.trace.of("run_started")).toHaveLength(1);
    const cut = Promise.withResolvers<void>();
    settle.mockImplementationOnce(async function(this: Seat) {
      cut.resolve();
      await new Promise(resolve => this.own.abortSignal!.addEventListener("abort", resolve, { once: true }));
      throw new Error("Fixture shutdown");
    });
    const second = s.harness.talk!(scope, "keeper", "Check again.", new WatchedSink());
    await cut.promise;
    expect(await mail()).toEqual(["rph.said", "rph.said", "rph.input"]);
    const tasks = (await seat!.harness.inspect(seat!.own)).tasks;
    expect(tasks.filter(t => t.record.conversationId !== conversation && t.record.kind === "pi.tool" && t.record.state.status === "running")).toHaveLength(3);
    await s.restart(true);
    await second;
    const abandoned = s.trace.of("run_started")[1]!.run;
    const target = { scope: bound, run: abandoned, generation: bound.generation };
    expect((await s.harness.watches!.tracePage!(target, {})).items.map(r => r.kind)).toEqual(["run_started", "agent_started"]);
    await recover(abandoned);
    await recover(run, false);
    expect(s.trace.of("run_started")).toHaveLength(2);
    if ((mode === "limit" || mode === "retry")) {
      const opening = spyOn(Seat.prototype, "loop").mockImplementationOnce(async function (this: Seat) {
        claimed.resolve();
        await new Promise(resolve => this.own.abortSignal!.addEventListener("abort", resolve, { once: true }));
        throw new Error("Fixture shutdown");
      });
      try {
        const attempt = recover().catch(error => expect(error.message).toBe("Fixture shutdown"));
        await claimed.promise;
        await s.restart(true);
        await attempt;
        await recover();
        expect(await s.harness.talks!.head!(bound)).toMatchObject({ latestRun: run, restartFailures: 1, stoppable: { run } });
        expect(opening).toHaveBeenCalledTimes(1);
        if (mode === "retry") {
          complete = true;
          held.open();
          await s.harness.talk!(scope, "keeper", "Continue the survey.", sink);
          expect(sink.text).toBe("Found the lamps.");
          const words = all(s.model.requests.at(-1)!);
          expect(words.split("Check again.")).toHaveLength(2);
          expect(words.indexOf("Check again.")).toBeLessThan(words.indexOf("Continue the survey."));
          expect(await s.harness.talks!.head!(bound)).not.toHaveProperty("restartFailures");
          return;
        }
        expect(await s.harness.talks!.stop(scope)).toBe(true);
        await recover();
        expect(s.trace.of("run_started")).toHaveLength(2);
        expect((await s.harness.talks!.read(scope)).entries.filter(e => e.kind === "user" && e.text === "Check again.")).toHaveLength(1);
      } finally { opening.mockRestore(); }
      return;
    }
    complete = true;
    let predecessor = run;
    let recovered = recover();
    await recover();
    if (recut) {
      await claimed.promise;
      predecessor = s.trace.of("run_started")[2]!.run;
      await s.restart(true);
      await recovered;
      await recover();
      expect(s.trace.of("run_started")).toHaveLength(3);
      recut = false;
      recovered = recover(predecessor);
    }
    const send = mode === "stop" && s.harness.talk!(scope, "keeper", "One more lamp.", new WatchedSink());
    await until(s, () => parent > 2);
    expect(s.trace.of("resumed").map(r => r.event)).toContainEqual(expect.objectContaining({ previousRun: run }));
    expect(checked.sort()).toEqual([...reads].sort());
    expect(asked.sort()).toEqual(["east", "north", "north", "west"]);
    expect(observe).toHaveBeenCalledTimes(2);
    expect(ended(s, "listen")).toHaveLength(1);
    for (const text of ["east is bright", "west is bright", "north is dim"]) expect(ended(s, "listen")[0]!.text.split(text)).toHaveLength(2);
    const latest = s.trace.of("run_started").at(-1)!.run;
    expect(await s.harness.talks!.head!(bound)).toMatchObject({ previousRun: predecessor, latestRun: latest });
    expect((await s.harness.watches!.runHeads!(bound, abandoned, {})).items[0]).toMatchObject({ state: "parked", high: 2 });
    if (send) {
      await send;
      expect(s.harness.live!.say(USER, latest, "Use the lantern.")).toBe(true);
      expect(await s.harness.talks!.stop(scope)).toBe(true);
      await recovered;
      expect(s.trace.of("run_started")).toHaveLength(3);
      expect(s.harness.live!.running(USER)).toEqual([]);
      return;
    }
    held.open();
    await recovered;
    expect(sink.text).toBe("Found the lamps.");
    expect(s.harness.live!.running(USER)).toEqual([]);
    await s.restart(true);
    await recover(latest);
    expect(s.trace.of("run_started")).toHaveLength(mode === "reopen" ? 4 : 3);
    const entries = (await s.harness.talks!.read(scope)).entries;
    expect(entries.filter(e => e.kind === "user" && e.text === "Check again.")).toHaveLength(1);
  } finally {
    delivered.open();
    held.open();
    settle.mockRestore();
    observe.mockRestore();
    await s.close();
  }
});
