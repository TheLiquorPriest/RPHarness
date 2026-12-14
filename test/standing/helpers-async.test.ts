// Async helpers (`wait: false`), played-person invariant, partial start failures, `listen` with
// `until`, outlasting the starting piece, and SIGKILL restart recovery on the session's seat
// (task 4.46). Every name and text is invented.
import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NamesPort, TraceRecord } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { HELPER_REPORTER } from "../../src/durable/helpers";
import { type Answer, gate, type RecordedRequest, type Reply } from "../../src/testing/rig";
import { CHARACTER, CHAT, type HostToolFixture, request, stage, stageAt, textOf, USER } from "../harness/support";
import { all, ended, until, whose } from "./support";

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say, listen]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture ruler of tables.\nmodel: default\nstanding: true\ntools: [delegate, task, listen]\n---\nFixture GM: rule on what you are asked.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture scribe.\nmodel: default\ntools: [lamp_check]\n---\nFixture scribe: read what you are handed.\n";
const SCRIBE_LIMITED = "---\nname: scribe\ndescription: Fixture scribe.\nmodel: default\ntools: [lamp_check]\nlimits:\n  calls: 1\n---\nFixture scribe: read what you are handed.\n";
const CHARACTER_DEF = "---\nname: character\ndescription: Fixture person.\nmodel: default\nstanding: true\ntools: [delegate, task, listen]\n---\nFixture character{{#plays}}: you are {{plays}}{{/plays}}.\n";
const SECRET_SCRIBE = "---\nname: scribe\ndescription: Fixture scribe with secret access.\nmodel: default\ntools: [secret_read]\ngiven: [file:secret.md]\n---\nFixture secret scribe: you hold world secrets.\n";

const HANGS: HostToolFixture = { tier: "read", description: "Fixture: checks the lamp.", run: () => new Promise(() => undefined) };
const CHECKS: HostToolFixture = { tier: "read", description: "Fixture: checks the lamp.", run: async () => ({ content: [{ type: "text", text: "Fixture: the lamp is lit." }] }) };
const SECRET_TOOL: HostToolFixture = { tier: "read", description: "Fixture: reads secret world notes.", run: async () => ({ content: [{ type: "text", text: "Fixture secret: hidden plot." }] }) };

const FORBIDDEN_PI_TEXT = [
  "<harness>",
  "Tool result unavailable:",
  "Updated system prompt section",
  "Removed system prompt section",
  "was interrupted and may have partially run",
  "was parked: its caller ended with a restart",
];

const SCRIBE_BEFORE = "Fixture scribe: checking the east lantern before restart.";
const SCRIBE_DONE = "Fixture scribe: the east lantern burns bright.";

function calling(definition: string, tool: string): (record: TraceRecord) => boolean {
  return (record) => record.event.kind === "tool_started" && record.event.tool === tool && record.agent?.definition === definition;
}

function assertNoPiLeak(requests: readonly RecordedRequest[]): void {
  for (const req of requests) {
    const body = all(req);
    for (const forbidden of FORBIDDEN_PI_TEXT) {
      expect(body).not.toContain(forbidden);
    }
  }
}

async function restartChild(dir: string): Promise<void> {
  const gm: RecordedRequest[] = [];
  let chief = 0;
  const answer: Answer = (r): Reply => {
    const sys = whose(r);
    if (sys.includes("Fixture scribe:")) {
      return { pieces: [{ text: SCRIBE_BEFORE }, { call: "lamp_check", args: {}, id: "l-async" }] };
    }
    if (sys.includes("Fixture GM:")) {
      gm.push(r);
      if (gm.length === 1) {
        return { pieces: [{ call: "delegate", args: { agent: "scribe", brief: "Fixture brief: check the east lantern.", wait: false }, id: "d-async" }] };
      }
      // Piece 1 ends immediately after delegate(wait: false) returns, leaving @gm at rest while scribe-1 is still running!
      return { pieces: [{ text: "Fixture GM: piece one complete, resting while scribe works." }] };
    }
    chief += 1;
    if (chief === 1) return { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: dispatch the lantern check.", wait: true }, id: "s-1" }] };
    return { pieces: [{ text: "<reply>Fixture reply: dispatched.</reply>" }] };
  };
  const s = await stageAt(dir, {
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/scribe.md": SCRIBE },
    tools: { lamp_check: HANGS },
    answers: Array(16).fill(answer),
  });
  // Wait for turn 1 to finish (meaning @gm's piece 1 has already ended and @gm is at rest!) AND scribe-1 to be mid-lamp_check.
  const turnDone = s.turn(request("t1", { lead: "chief" }));
  await Promise.all([turnDone, s.trace.seen(calling("scribe", "lamp_check"))]);
  process.stdout.write("ready\n");
  // Wait to be SIGKILLed by the parent process.
  await new Promise(() => undefined);
}

if (process.env.ASYNC_HELPERS_CHILD !== undefined) {
  await restartChild(process.env.ASYNC_HELPERS_CHILD);
} else {
  for (const wait of ["from", "until"] as const) {
    test(`listen ${wait} resumes its live named producer after restart and does not turn idle into an answer`, async () => {
      const held = gate();
      const taken = Promise.withResolvers<void>();
      let chief = 0;
      let checks = 0;
      const beforeListen = Promise.withResolvers<void>();
      const s = await stage({
        durable: true,
        files: { ".agents/chief.md": CHIEF.replace("[say, listen]", "[task, listen]"), ".agents/scribe.md": SCRIBE },
        answers: Array(10).fill(async (r: RecordedRequest): Promise<Reply> => {
          if (whose(r).includes("Fixture scribe:")) {
            if (++checks === 1) return { pieces: [{ hold: gate() }, { text: "Not sent." }] };
            taken.resolve();
            return { pieces: [{ hold: held }, { text: SCRIBE_DONE }] };
          }
          if (++chief === 1) return { pieces: [{ call: "task", args: { agent: "scribe", wait: false, pieces: [{ name: "lamp", brief: "Fixture: inspect the lamp." }] }, id: "dispatch" }] };
          if (chief === 2) {
            await beforeListen.promise;
            return { pieces: [{ call: "listen", args: { [wait]: wait === "until" ? ["lamp", "lost"] : ["lamp"] }, id: "listen-lamp" }] };
          }
          return { pieces: [{ text: "<reply>Fixture: received the inspection.</reply>" }] };
        }),
      });
      const child = Seat.prototype.asyncChild;
      let seat: Seat | undefined;
      const observing = spyOn(Seat.prototype, "asyncChild").mockImplementation(function (this: Seat, ...args: Parameters<typeof child>) {
        seat = this;
        return child.apply(this, args);
      });
      try {
        const turn = s.turn(request("t1", { lead: "chief" }));
        await until(s, () => checks === 1 && chief === 2);
        if (wait === "until") {
          // Leave a second genuine Pi reporter at the cut between owning a conversation and admitting its first input.
          const [helper] = await seat!.activeHelpers();
          const input = helper!.input;
          const caller = await seat!.harness.conversation(input.callerConversation, seat!.own);
          await caller!.commit(async (tx) => {
            const taskId = await tx.createTask(HELPER_REPORTER, {
              ...input, name: "lost", agent: { ...input.agent, id: "scribe-2" }, requestId: "fixture-lost",
            }, { ownership: { kind: "conversation" }, background: true, abandonOnRestart: false });
            await tx.createConversation({ ownership: { kind: "task", taskId } });
          }, seat!.own);
        }
        beforeListen.resolve();
        await until(s, async () => {
          if (seat === undefined) return false;
          const [helper] = await seat.activeHelpers();
          return helper !== undefined && (await seat.parkedTasks(helper.input.callerConversation, seat.own)).some((t) => t.callId === "listen-lamp");
        });
        await s.restart(true);
        await turn;
        const next = s.turn(request("t1", { lead: "chief", resume: {} }));
        await taken.promise;
        expect(ended(s, "listen")).toEqual([]);
        held.open();
        expect((await next).outcome.status).toBe("released");
        expect(ended(s, "listen").map((result) => result.text)).toEqual([expect.stringContaining(SCRIBE_DONE)]);
        if (wait === "until") expect(ended(s, "listen")[0]?.text).toContain("scribe-2 (lost), which you started, did not finish: it was stopped");
        expect(ended(s, "task")).toHaveLength(1);
        expect(checks).toBe(2);
      } finally {
        beforeListen.resolve();
        observing.mockRestore();
        held.open();
        await s.close();
      }
    });
  }

  test("a missing helper is refused, from waits only for its own producer, and cancellation wakes until without restarting either piece", async () => {
    const east = gate();
    const west = gate();
    const started: string[] = [];
    let gm = 0;
    let chief = 0;
    const s = await stage({
      durable: true,
      files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/scribe.md": SCRIBE },
      answers: Array(20).fill((r: RecordedRequest): Reply => {
        const sys = whose(r);
        if (sys.includes("Fixture scribe:")) {
          const place = all(r).includes("east door") ? "east" : "west";
          started.push(place);
          return { pieces: [{ hold: place === "east" ? east : west }, { text: `Fixture: checked ${place}.` }] };
        }
        if (sys.includes("Fixture GM:")) {
          switch (++gm) {
            case 1: return { pieces: [{ call: "task", id: "doors", args: { agent: "scribe", wait: false, pieces: [
              { name: "east", brief: "Check the east door." }, { name: "west", brief: "Check the west door." },
            ] } }] };
            case 2: return { pieces: [{ call: "listen", args: { from: ["missing"] }, id: "bad-from" }] };
            case 3: return { pieces: [{ call: "listen", args: { until: ["missing"] }, id: "bad-until" }] };
            case 4: return { pieces: [{ call: "listen", args: { from: ["east"] }, id: "east-answer" }] };
            case 5: return { pieces: [{ call: "listen", args: { until: ["west"] }, id: "west-answer" }] };
            default: return { pieces: [{ text: "Fixture: only east answered." }] };
          }
        }
        if (++chief === 1) return { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture: check both.", wait: true }, id: "ask" }] };
        return { pieces: [{ text: "<reply>Fixture: east checked.</reply>" }] };
      }),
    });
    const active = Seat.prototype.activeHelpers;
    let seat: Seat | undefined;
    const observing = spyOn(Seat.prototype, "activeHelpers").mockImplementation(async function (this: Seat, ...args: Parameters<typeof active>) {
      const helpers = await active.apply(this, args);
      if (helpers.some((h) => h.input.name === "west")) seat = this;
      return helpers;
    });
    const parked = async (call: string) => {
      if (seat === undefined) return false;
      const helper = (await active.call(seat)).find((h) => h.input.name === "west");
      return helper !== undefined && (await seat.parkedTasks(helper.input.callerConversation, seat.own)).some((task) => task.callId === call);
    };
    try {
      const turn = s.turn(request("t1", { lead: "chief" }));
      await until(s, async () => started.length === 2 && await parked("east-answer"));
      expect(ended(s, "listen").map((item) => item.text)).toEqual([expect.stringContaining("missing"), expect.stringContaining("missing")]);
      east.open();
      await until(s, () => parked("west-answer"));
      expect(ended(s, "listen")[2]?.text).toContain("Fixture: checked east.");
      const producer = (await active.call(seat!)).find((h) => h.input.name === "west")!;
      await seat!.harness.abortTask(producer.taskId, seat!.own);
      expect((await turn).outcome.status).toBe("released");
      expect(ended(s, "listen")[3]?.text).toContain("it was stopped");
      expect(started.sort()).toEqual(["east", "west"]);
    } finally {
      observing.mockRestore();
      east.open();
      west.open();
      await s.close();
    }
  });

  test("task with wait: false returns started handles immediately while helpers run concurrently, and listen with until parks and wakes with both helper_answers", async () => {
    const eastGate = gate();
    const westGate = gate();
    let eastEntered = false;
    let westEntered = false;
    const gmRequests: RecordedRequest[] = [];
    let chief = 0;

    const s = await stage({
      durable: true,
      files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/scribe.md": SCRIBE },
      answers: Array(20).fill((r: RecordedRequest): Reply => {
        const sys = whose(r);
        if (sys.includes("Fixture scribe:")) {
          const body = all(r);
          if (body.includes("east door")) {
            eastEntered = true;
            return { pieces: [{ hold: eastGate }, { text: "Fixture scribe: the east door is barred." }] };
          }
          westEntered = true;
          return { pieces: [{ hold: westGate }, { text: "Fixture scribe: the west door is open." }] };
        }
        if (sys.includes("Fixture GM:")) {
          gmRequests.push(r);
          if (gmRequests.length === 1) {
            return {
              pieces: [
                {
                  call: "task",
                  args: {
                    agent: "scribe",
                    wait: false,
                    pieces: [
                      { name: "east-door", brief: "Fixture brief: inspect the east door." },
                      { name: "west-door", brief: "Fixture brief: inspect the west door." },
                    ],
                  },
                  id: "t-async",
                },
              ],
            };
          }
          if (gmRequests.length === 2) {
            // While both helpers are still blocked on their gates, GM already got the immediate `started` answer and now calls `listen` with `until`.
            return { pieces: [{ call: "listen", args: { until: ["east-door", "west-door"] }, id: "l-helpers" }] };
          }
          return { pieces: [{ text: "Fixture GM: both doors accounted for." }] };
        }
        chief += 1;
        if (chief === 1) return { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: check both doors.", wait: true }, id: "s-1" }] };
        return { pieces: [{ text: "<reply>Fixture reply: doors checked.</reply>" }] };
      }),
    });

    try {
      const turnPromise = s.turn(request("t1", { lead: "chief" }));
      // Wait until GM has already called `listen` (meaning `task` returned immediately BEFORE either gate opened!) and both scribes reached their gates concurrently.
      await until(s, () => gmRequests.length >= 2 && eastEntered && westEntered);
      await s.trace.seen(calling("gm", "listen"));

      // Verify `task` returned immediately with the `started` line before either helper finished.
      const [taskCall] = ended(s, "task");
      expect(taskCall?.error).toBeUndefined();
      expect(taskCall?.text).toContain("2 have started: scribe-1 (east-door), scribe-2 (west-door).");
      expect(s.trace.of("agent_ended").filter((rec) => rec.agent?.definition === "scribe")).toHaveLength(0);

      // Now open both gates: both helpers finish and `listen` wakes with both answers.
      eastGate.open();
      westGate.open();

      const { outcome } = await turnPromise;
      expect(outcome.status).toBe("released");

      const [listenCall] = ended(s, "listen");
      expect(listenCall?.error).toBeUndefined();
      expect(listenCall?.text).toContain("scribe-1 (east-door), which you started, has ended, and answers:");
      expect(listenCall?.text).toContain("Fixture scribe: the east door is barred.");
      expect(listenCall?.text).toContain("scribe-2 (west-door), which you started, has ended, and answers:");
      expect(listenCall?.text).toContain("Fixture scribe: the west door is open.");

      expect(gmRequests).toHaveLength(3);
      assertNoPiLeak(gmRequests);
    } finally {
      await s.close();
    }
  });

  test("a delegate(wait: false) helper that outlasts its starter's piece wakes a new piece of the starter session when it finishes", async () => {
    const helperGate = gate();
    let helperStarted = false;
    const gmRequests: RecordedRequest[] = [];
    let chief = 0;

    const s = await stage({
      durable: true,
      files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/scribe.md": SCRIBE },
      answers: Array(20).fill((r: RecordedRequest): Reply => {
        const sys = whose(r);
        if (sys.includes("Fixture scribe:")) {
          helperStarted = true;
          return { pieces: [{ hold: helperGate }, { text: "Fixture scribe: the bridge is sound." }] };
        }
        if (sys.includes("Fixture GM:")) {
          gmRequests.push(r);
          if (gmRequests.length === 1) {
            return { pieces: [{ call: "delegate", args: { agent: "scribe", brief: "Fixture brief: inspect the bridge.", wait: false }, id: "d-async" }] };
          }
          if (gmRequests.length === 2) {
            // Finish piece 1 immediately WITHOUT waiting for scribe-1.
            return { pieces: [{ text: "Fixture GM: piece one done while scribe still works." }] };
          }
          // Piece 2, woken by scribe-1's answer!
          return { pieces: [{ text: "Fixture GM: piece two received the bridge report." }] };
        }
        chief += 1;
        if (chief === 1) return { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: send someone to the bridge.", wait: true }, id: "s-1" }] };
        return { pieces: [{ text: "<reply>Fixture reply: sent.</reply>" }] };
      }),
    });

    try {
      // Turn 1 finishes while scribe-1 is STILL blocked on `helperGate`!
      const { outcome } = await s.turn(request("t1", { lead: "chief" }));
      expect(outcome.status).toBe("released");
      const [delCall] = ended(s, "delegate");
      expect(delCall?.error).toBeUndefined();
      expect(delCall?.text).toContain("scribe-1 has started.");

      await until(s, () => helperStarted);
      // @gm has finished piece 1 (2 requests) and scribe-1 has NOT finished yet.
      expect(gmRequests).toHaveLength(2);
      expect(s.trace.of("agent_ended").filter((rec) => rec.agent?.definition === "scribe")).toHaveLength(0);

      // Release scribe-1: it finishes and wakes a NEW piece (piece 2) of @gm at rest!
      helperGate.open();
      await until(s, () => gmRequests.length >= 3);
      await until(s, () => s.trace.of("agent_ended").filter((rec) => rec.agent?.key === "gm").length >= 2);

      const piece2Body = all(gmRequests[2]!);
      expect(piece2Body).toContain("scribe-1, which you started, has ended, and answers:");
      expect(piece2Body).toContain("Fixture scribe: the bridge is sound.");
      assertNoPiLeak(gmRequests);
    } finally {
      await s.close();
    }
  });

  test("a wait: false helper that hits a limit delivers helper_failed into its starter's inbox", async () => {
    const gmRequests: RecordedRequest[] = [];
    let chief = 0;

    const s = await stage({
      durable: true,
      files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/scribe.md": SCRIBE_LIMITED },
      tools: { lamp_check: CHECKS },
      answers: Array(20).fill((r: RecordedRequest): Reply => {
        const sys = whose(r);
        if (sys.includes("Fixture scribe:")) {
          // Scribe has `limits.calls: 1`: making a tool call on call 1 forces a 2nd call which hits its limit!
          return { pieces: [{ text: "Fixture scribe: partial draft." }, { call: "lamp_check", args: {}, id: "l-lim" }] };
        }
        if (sys.includes("Fixture GM:")) {
          gmRequests.push(r);
          if (gmRequests.length === 1) {
            return { pieces: [{ call: "delegate", args: { agent: "scribe", brief: "Fixture brief: check the lamp.", wait: false }, id: "d-lim" }] };
          }
          if (gmRequests.length === 2) {
            return { pieces: [{ call: "listen", args: { until: ["scribe-1"] }, id: "l-lim-wait" }] };
          }
          return { pieces: [{ text: "Fixture GM: noted the limit failure." }] };
        }
        chief += 1;
        if (chief === 1) return { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: run the limited scribe.", wait: true }, id: "s-1" }] };
        return { pieces: [{ text: "<reply>Fixture reply: handled.</reply>" }] };
      }),
    });

    try {
      const { outcome } = await s.turn(request("t1", { lead: "chief" }));
      expect(outcome.status).toBe("released");
      const [listenCall] = ended(s, "listen");
      expect(listenCall?.error).toBeUndefined();
      expect(listenCall?.text).toContain("scribe-1, which you started, did not finish: it reached one of its limits.");
      expect(listenCall?.text).toContain("What it last wrote: Fixture scribe: partial draft.");
      assertNoPiLeak(gmRequests);
    } finally {
      await s.close();
    }
  });

  test("a standing session playing a person (@character:Mara) calling delegate and task with agent: scribe starts instances of character playing Mara, tells started_as_own, and leaks zero scribe tools or reads", async () => {
    const names: NamesPort = {
      agent: (_scope, agent) => ({ name: agent.definition }),
      played: async (_scope, words) => (words.toLowerCase().includes("mara") ? { id: "c-mara", name: "Mara" } : undefined),
    };
    const charRequests: RecordedRequest[] = [];
    const helperRequests: RecordedRequest[] = [];
    const secretScribeRequests: RecordedRequest[] = [];
    let chief = 0;

    const s = await stage({
      durable: true,
      names,
      files: {
        ".agents/chief.md": CHIEF,
        ".agents/character.md": CHARACTER_DEF,
        ".agents/scribe.md": SECRET_SCRIBE,
        "secret.md": "Fixture secret: the king's hidden vault is under the bell tower.\n",
      },
      tools: { secret_read: SECRET_TOOL },
      answers: Array(20).fill((r: RecordedRequest): Reply => {
        const sys = whose(r);
        if (sys.includes("Fixture secret scribe")) {
          secretScribeRequests.push(r);
          return { pieces: [{ text: "SHOULD NEVER RUN" }] };
        }
        if (sys.includes("Fixture character")) {
          const body = all(r);
          if (body.includes("Fixture brief: check own memory") || body.includes("Fixture brief: async memory")) {
            helperRequests.push(r);
            return { pieces: [{ text: body.includes("async memory") ? "Fixture Mara helper 2: I recall the harbour." : "Fixture Mara helper 1: I recall the pier." }] };
          }
          charRequests.push(r);
          if (charRequests.length === 1) {
            return { pieces: [{ call: "delegate", args: { agent: "scribe", brief: "Fixture brief: check own memory." }, id: "d-char" }] };
          }
          if (charRequests.length === 2) {
            return { pieces: [{ call: "task", args: { agent: "scribe", wait: false, pieces: [{ name: "harbour", brief: "Fixture brief: async memory." }] }, id: "t-char" }] };
          }
          if (charRequests.length === 3) {
            return { pieces: [{ call: "listen", args: { until: ["harbour"] }, id: "l-char" }] };
          }
          return { pieces: [{ text: "Fixture Mara: I remember both the pier and the harbour." }] };
        }
        chief += 1;
        if (chief === 1) return { pieces: [{ call: "say", args: { to: "@character:Mara", text: "Fixture words: what do you remember?", wait: true }, id: "s-1" }] };
        return { pieces: [{ text: "<reply>Fixture reply: Mara spoke.</reply>" }] };
      }),
    });

    try {
      const { outcome } = await s.turn(request("t1", { lead: "chief" }));
      expect(outcome.status).toBe("released");

      // Secret scribe definition NEVER ran!
      expect(secretScribeRequests).toHaveLength(0);
      expect(helperRequests).toHaveLength(2);

      // Both helpers ran as instances of `character` playing Mara, holding zero `secret_read` tools and zero `secret.md` content.
      for (const req of helperRequests) {
        expect(whose(req)).toContain("you are Mara");
        expect(all(req)).not.toContain("king's hidden vault");
        const toolNames = (req.tools ?? []).map((t) => t.name);
        expect(toolNames).not.toContain("secret_read");
      }

      const startedHelpers = s.trace.of("agent_started").filter((rec) => rec.agent?.parent !== undefined);
      expect(startedHelpers).toHaveLength(2);
      for (const rec of startedHelpers) {
        expect(rec.agent?.definition).toBe("character");
        expect(rec.agent?.plays).toBe("c-mara");
      }

      // Both delegate and task(wait: false) reported `started_as_own`.
      const [delCall] = ended(s, "delegate");
      expect(delCall?.error).toBeUndefined();
      expect(delCall?.text).toContain("You play Mara, so character-1 was started as an instance of your own definition, playing Mara, and not as scribe.");
      expect(delCall?.text).toContain("Fixture Mara helper 1: I recall the pier.");

      const [taskCall] = ended(s, "task");
      expect(taskCall?.error).toBeUndefined();
      expect(taskCall?.text).toContain("You play Mara, so character-2 was started as an instance of your own definition, playing Mara, and not as scribe.");
      expect(taskCall?.text).toContain("character-2 (harbour) has started.");

      const [listenCall] = ended(s, "listen");
      expect(listenCall?.text).toContain("character-2 (harbour), which you started, has ended, and answers:");
      expect(listenCall?.text).toContain("Fixture Mara helper 2: I recall the harbour.");
    } finally {
      await s.close();
    }
  });

  test("partial start failure in multi-piece task(wait: false) reports started_not for the oversized piece while valid pieces start and answer", async () => {
    const gmRequests: RecordedRequest[] = [];
    let chief = 0;
    const HUGE = `${"Fixture oversized chronicle line with many words.\n".repeat(2500)}`;

    const s = await stage({
      durable: true,
      // Give the model a context window (20,000 tokens) large enough for GM and normal scribes, small enough that attaching `huge.md` triggers `too_large`.
      contextWindow: 20_000,
      config: "results:\n  doorTokens: ~\n",
      files: {
        ".agents/chief.md": CHIEF,
        ".agents/gm.md": GM,
        ".agents/scribe.md": SCRIBE,
        [`chats/${CHARACTER}/${CHAT}/persistent-workspace/huge.md`]: HUGE,
      },
      answers: Array(20).fill((r: RecordedRequest): Reply => {
        const sys = whose(r);
        if (sys.includes("Fixture scribe:")) {
          const body = all(r);
          return { pieces: [{ text: body.includes("note A") ? "Fixture scribe: note A is clear." : "Fixture scribe: note B is clear." }] };
        }
        if (sys.includes("Fixture GM:")) {
          gmRequests.push(r);
          if (gmRequests.length === 1) {
            return {
              pieces: [
                {
                  call: "task",
                  args: {
                    agent: "scribe",
                    wait: false,
                    pieces: [
                      { name: "small-a", brief: "Fixture brief: read note A." },
                      { name: "too-big", brief: "Fixture brief: read huge chronicle.", attach: ["file:persistent-workspace/huge.md"] },
                      { name: "small-b", brief: "Fixture brief: read note B." },
                    ],
                  },
                  id: "t-partial",
                },
              ],
            };
          }
          if (gmRequests.length === 2) {
            return { pieces: [{ call: "listen", args: { until: ["small-a", "small-b"] }, id: "l-partial" }] };
          }
          return { pieces: [{ text: "Fixture GM: both valid notes read." }] };
        }
        chief += 1;
        if (chief === 1) return { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: run three pieces.", wait: true }, id: "s-1" }] };
        return { pieces: [{ text: "<reply>Fixture reply: partial task done.</reply>" }] };
      }),
    });

    try {
      const { outcome } = await s.turn(request("t1", { lead: "chief" }));
      expect(outcome.status).toBe("released");

      const [taskCall] = ended(s, "task");
      expect(taskCall?.error).toBeUndefined();
      expect(taskCall?.text).toContain("2 have started: scribe-1 (small-a), scribe-3 (small-b).");
      expect(taskCall?.text).toContain("too-big: scribe could not start:");
      expect(taskCall?.text).toContain("The others started.");

      const [listenCall] = ended(s, "listen");
      expect(listenCall?.error).toBeUndefined();
      expect(listenCall?.text).toContain("Fixture scribe: note A is clear.");
      expect(listenCall?.text).toContain("Fixture scribe: note B is clear.");
      expect(s.trace.of("agent_started").filter((rec) => rec.agent?.definition === "scribe")).toHaveLength(2);
    } finally {
      await s.close();
    }
  });

  test("stopping a standing session stops its live wait: false helper even after its starting piece ended", async () => {
    const helperGate = gate();
    let helperStarted = false;
    const gmRequests: RecordedRequest[] = [];
    let chief = 0;

    const s = await stage({
      durable: true,
      files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/scribe.md": SCRIBE },
      answers: Array(16).fill((r: RecordedRequest): Reply => {
        const sys = whose(r);
        if (sys.includes("Fixture scribe:")) {
          helperStarted = true;
          return { pieces: [{ hold: helperGate }, { text: "Fixture scribe: should be stopped." }] };
        }
        if (sys.includes("Fixture GM:")) {
          gmRequests.push(r);
          if (gmRequests.length === 1) {
            return { pieces: [{ call: "delegate", args: { agent: "scribe", brief: "Fixture brief: watch the jetty.", wait: false }, id: "d-stop" }] };
          }
          return { pieces: [{ text: "Fixture GM: piece one ended." }] };
        }
        chief += 1;
        if (chief === 1) return { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: watch the jetty.", wait: true }, id: "s-1" }] };
        return { pieces: [{ text: "<reply>Fixture reply: watching.</reply>" }] };
      }),
    });

    try {
      const { outcome } = await s.turn(request("t1", { lead: "chief" }));
      expect(outcome.status).toBe("released");
      await until(s, () => helperStarted);

      // @gm is at rest while scribe-1 is still running; stopping @gm stops scribe-1.
      const stopped = await s.harness.live.stopSession(USER, CHAT, "gm");
      expect(stopped).toBe(true);
      helperGate.open();
      await s.trace.seen((rec) => rec.event.kind === "agent_ended" && rec.agent?.definition === "scribe");
      const scribeEnded = s.trace.of("agent_ended").find((rec) => rec.agent?.definition === "scribe");
      expect(scribeEnded?.event.status).toBe("stopped");
    } finally {
      await s.close();
    }
  });

  test("SIGKILL restart mid-wait:false helper after starter piece ended finds the helper on its session's seat, finishes it, and wakes the resting starter session with helper_answer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rph-async-restart-"));
    try {
      const proc = Bun.spawn([process.execPath, import.meta.path], {
        env: { ...process.env, ASYNC_HELPERS_CHILD: dir },
        stdout: "pipe",
        stderr: "inherit",
      });
      const reader = proc.stdout.getReader();
      let heard = "";
      while (!heard.includes("ready")) {
        const { value, done } = await reader.read();
        if (done) break;
        heard += new TextDecoder().decode(value);
      }
      proc.kill(9);
      await proc.exited;
      expect(heard).toContain("ready");

      const scribeAfter: RecordedRequest[] = [];
      const gmAfter: RecordedRequest[] = [];
      const s = await stageAt(dir, {
        durable: true,
        files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/scribe.md": SCRIBE },
        tools: { lamp_check: CHECKS },
        answers: Array(16).fill((r: RecordedRequest): Reply => {
          const sys = whose(r);
          if (sys.includes("Fixture scribe:")) {
            scribeAfter.push(r);
            return { pieces: [{ text: SCRIBE_DONE }] };
          }
          if (sys.includes("Fixture GM:")) {
            gmAfter.push(r);
            return { pieces: [{ text: "Fixture GM: piece two received the recovered lantern answer." }] };
          }
          return { pieces: [{ text: "<reply>Fixture reply.</reply>" }] };
        }),
      });
      try {
        // Opening the chat's seat (e.g. listing standing sessions) finds the surviving wait: false helper on @gm's seat and takes it up!
        await s.harness.sessions.standing(USER, CHAT);
        await until(s, () => gmAfter.length >= 1 && s.trace.of("agent_ended").some((rec) => rec.agent?.key === "gm"));

        // Scribe resumed from its pre-kill work (not started from scratch) and finished once.
        expect(scribeAfter).toHaveLength(1);
        expect(all(scribeAfter[0]!)).toContain(SCRIBE_BEFORE);

        // Resting @gm woke piece 2 with scribe-1's helper_answer and zero Pi leaks.
        expect(gmAfter).toHaveLength(1);
        const gmBody = all(gmAfter[0]!);
        expect(gmBody).toContain("scribe-1, which you started, has ended, and answers:");
        expect(gmBody).toContain(SCRIBE_DONE);
        assertNoPiLeak([...scribeAfter, ...gmAfter]);
      } finally {
        await s.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
