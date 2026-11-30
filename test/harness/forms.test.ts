// The reply's forms (§10.6, §10.7): the two-step form for a connection that does not keep tags; the
// narrator's draft, read by the lead and released (three calls); the narrator live (two calls); and
// one reply per generation, a second attempt answered with a plain line from a file.
import { afterEach, describe, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import { loadGuidance } from "../../src/files";
import { briefingAround, CONTRACT_MARK, contractFor, gate, PROMPT, request, type Stage, stage, textOf, WatchedSink } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const SECOND = "The reply for this turn has already gone out. Nothing more goes to the chat.";
const BRIEF = "Wren says the boat has not come. Keep to her words; do not name the boat.";
const PRESET = { temperature: 0.9, top_p: 0.95, stop: ["\nPlayer:"] };

function lastToolResult(messages: readonly Message[]): string {
  const result = messages.filter((message) => message.role === "toolResult").at(-1);
  return result === undefined ? "" : textOf(result);
}

describe("the two-step form", () => {
  test("working text is never shown; the plain text of a message that ends with no work left is the reply, shown whole; the intent record written to its file reaches the host", async () => {
    const more = gate();
    const intent = "Wants: news of the boat. Engine lane: nothing changes.";
    const s = (open = await stage({
      config: "reply:\n  form: two-step\n",
      answers: [
        { pieces: [{ text: "Checking what the notes say first." }, { call: "file_write", args: { path: "sessions/s1/turns/t1/scratch/intent.md", op: "write", text: intent } }] },
        { pieces: [{ text: "Wren shakes her head." }, { hold: more }, { text: " No boat, not in this sea." }] },
      ],
    }));
    const sink = new WatchedSink(s.clock);

    const turn = s.turn(request("t1", { lead: "lead" }), sink);
    await s.trace.seen((record) => record.event.kind === "call_started" && record.event.call === 2);
    await s.clock.idle();
    // Mid-message, nothing is shown: the text is shown only once its message ends as the reply.
    expect(sink.pieces).toEqual([]);
    more.open();
    const { outcome } = await turn;

    expect(outcome).toMatchObject({ status: "released", form: "message", reply: "Wren shakes her head. No boat, not in this sea." });
    expect(s.model.requests).toHaveLength(2);
    expect(sink.pieces.map((piece) => piece.text)).toEqual(["Wren shakes her head. No boat, not in this sea."]);
    expect(sink.text).not.toContain("Checking");
    // The contract the lead was given is the two-step one, in the opening block and again where RPH's own briefing template puts it.
    const contract = await contractFor(s, "two_step");
    const opening = textOf(s.model.requests[0]!.messages[0]!);
    expect(opening).toContain(contract);
    expect(opening).not.toContain(await contractFor(s, "tags"));
    const briefing = textOf(s.model.requests[0]!.messages.at(-1)!);
    expect(briefing).toBe((await briefingAround("reply:\n  form: two-step\n")).replace(CONTRACT_MARK, contract));
    expect(s.told.map((told) => told.kind)).toEqual(["intent", "released", "ended"]);
    expect(s.told[0]!.payload).toBe(intent);
    // The record began as the lead's write of its file began, inside that call; its end is the intent.
    const kinds = s.trace.records.map((record) => record.event.kind);
    expect(kinds.filter((kind) => kind === "intent_began" || kind === "intent")).toEqual(["intent_began", "intent"]);
    expect(kinds.indexOf("intent_began")).toBeGreaterThan(kinds.indexOf("tool_started"));
    expect(kinds.indexOf("intent_began")).toBeLessThan(kinds.indexOf("tool_ended"));
  });

  test("connections.<connection>.reply.form and reply.streamAnyway from the chat's config reach the turn: whole at the end by default, streamed when named", async () => {
    // A lead on a connection of its own name; the chat's config names that connection.
    const teller = "---\nname: teller\ndescription: Fixture lead on a connection that does not keep tags.\nmodel: slow-link\ntools: [todo]\ngiven: [prompt:*]\n---\nFixture teller: answer the player.\n";
    const shown = async (config: string): Promise<{ atHold: string[]; pieces: string[]; form: string | undefined }> => {
      const more = gate();
      const s = await stage({
        files: { ".agents/teller.md": teller, "chats/wren-hale/lighthouse/config.yml": config },
        answers: [{ pieces: [{ text: "Wren shakes her head." }, { hold: more }, { text: " No boat, not in this sea." }] }],
      });
      try {
        const sink = new WatchedSink(s.clock);
        const turn = s.turn(request("t1", { lead: "teller" }), sink);
        await s.trace.seen((record) => record.event.kind === "call_started");
        if (config.includes("streamAnyway")) await sink.until(() => sink.text !== "");
        await s.clock.idle();
        const atHold = sink.pieces.map((piece) => piece.text);
        more.open();
        const { outcome } = await turn;
        return { atHold, pieces: sink.pieces.map((piece) => piece.text), form: outcome.form };
      } finally {
        await s.close();
      }
    };

    const whole = await shown("connections:\n  slow-link:\n    reply:\n      form: two-step\n");
    expect(whole).toEqual({ atHold: [], pieces: ["Wren shakes her head. No boat, not in this sea."], form: "message" });
    const streamed = await shown("connections:\n  slow-link:\n    reply:\n      form: two-step\nreply:\n  streamAnyway: [slow-link]\n");
    expect(streamed).toEqual({ atHold: ["Wren shakes her head."], pieces: ["Wren shakes her head.", " No boat, not in this sea."], form: "message" });
  });
});

describe("no reply", () => {
  test("a run that ends with no reply: the sink's error is no-reply and carries the last message's text", async () => {
    const s = (open = await stage({
      answers: [{ pieces: [{ text: "Weighing the tide tables." }, { call: "todo", args: { items: [{ text: "check the tide" }] } }] }, { pieces: [{ text: "Nothing to tell yet; the tide decides." }] }],
    }));

    const { outcome, sink } = await s.turn(request("t1", { lead: "lead" }));

    expect(outcome).toMatchObject({ status: "no-reply", released: false });
    expect(sink.text).toBe("");
    expect(sink.errors).toEqual([{ code: "no-reply", text: "Nothing to tell yet; the tide decides." }]);
  });
});

describe("the thinking block", () => {
  test("progress.show least: only the silence line reaches the thinking block", async () => {
    const more = gate();
    const s = (open = await stage({
      config: "progress:\n  show: least\n",
      answers: [{ pieces: [{ call: "todo", args: { items: [{ text: "check the lamp" }] } }] }, { pieces: [{ hold: more }, { text: "<reply>The lamp holds.</reply>" }] }],
    }));
    const sink = new WatchedSink(s.clock);

    const turn = s.turn(request("t1", { lead: "lead" }), sink);
    await s.trace.seen((record) => record.event.kind === "call_started" && record.event.call === 2);
    s.clock.advance(60_000);
    more.open();
    const { outcome } = await turn;

    expect(outcome).toMatchObject({ status: "released", reply: "The lamp holds." });
    // Started, the tool and writing are kept back; the line that keeps a silent turn alive is not.
    expect(sink.lines.map((line) => line.line)).toEqual(["Still working (1:00)."]);
  });
});

describe("a finished file", () => {
  test("reply_release of a file: the sink gets the whole text in one piece, Release.form file with its path", async () => {
    const text = "The lamp turns. Wren sets down the cloth.\n\nNo boat tonight, she says. Not in this sea.\n";
    const s = (open = await stage({
      files: { "chats/wren-hale/lighthouse/persistent-workspace/reply.md": text },
      answers: [{ pieces: [{ call: "reply_release", args: { path: "persistent-workspace/reply.md" } }] }, { pieces: [{ text: "Released." }] }],
    }));

    const { outcome, sink } = await s.turn(request("t1", { lead: "lead" }));

    expect(outcome).toMatchObject({ status: "released", form: "file", reply: text });
    expect(sink.pieces.map((piece) => piece.text)).toEqual([text]);
    expect(sink.finished).toHaveLength(1);
    const release = { by: { definition: "lead" }, form: "file", path: "persistent-workspace/reply.md", length: text.length };
    expect(s.told.find((told) => told.kind === "released")?.payload).toMatchObject(release);
    expect(s.trace.of("released")).toHaveLength(1);
    expect(s.trace.of("released")[0]!.event.release).toMatchObject(release);
  });
});

describe("the narrator", () => {
  test("draft first: the lead hands over a brief, reads the draft, and releases it whole; four calls", async () => {
    const s = (open = await stage({
      drafted: true,
      answers: [
        { pieces: [{ text: "<intent>Hand the prose over.</intent>" }, { call: "write_reply", args: { brief: BRIEF } }] },
        { pieces: [{ text: " has not come," }, { text: " Wren says, and turns back to the brass." }] },
        { pieces: [{ call: "reply_release", args: {} }] },
        { pieces: [{ text: "Released." }] },
      ],
    }));

    const { outcome, sink } = await s.turn(request("t1", { prefill: "The boat", prompt: [...PROMPT, { role: "assistant", content: "The boat" }], presetSampling: PRESET, replyMaxTokens: 600 }));

    expect(outcome).toMatchObject({ status: "released", form: "narrator", reply: " has not come, Wren says, and turns back to the brass." });
    expect(s.model.requests).toHaveLength(4);
    // Sent whole, once the lead released it.
    expect(sink.pieces.map((piece) => piece.text)).toEqual([" has not come, Wren says, and turns back to the brass."]);
    const narrator = s.model.requests[1]!;
    // The prompt exactly as it was sent, then what the narrator reads and then its own definition (§5.2: `WRITING.md` is part 4, the definition part 5), then the brief, then the prefilled start to go on from.
    expect(narrator.messages.slice(0, PROMPT.length).map((message) => [message.role, textOf(message)])).toEqual(PROMPT.map((message) => [message.role, message.content as string]));
    const after = narrator.messages.slice(PROMPT.length);
    expect(after.map((message) => message.role)).toEqual(["system", "user", "assistant"]);
    expect(textOf(after[0]!)).toStartWith("# Writing the reply");
    expect(textOf(after[0]!)).toContain("The prompt above is the one the chat application assembled for this reply.");
    expect(textOf(after[1]!)).toBe(BRIEF);
    expect(textOf(after[2]!)).toBe("The boat");
    expect(narrator.tools).toEqual([]);
    expect(narrator.options).toMatchObject({ temperature: 0.9, maxTokens: 600, samplingParams: { top_p: 0.95, stop: ["\nPlayer:"] } });
    // The lead's own calls keep its own sampling.
    expect(s.model.requests[0]!.options.temperature).toBeUndefined();
    // The lead read the draft: the reply in one piece is the draft's one part, `reply`, kept in the turn's folder, and the answer names it.
    const narratorStarted = s.trace.of("agent_started").find((record) => record.agent?.definition === "narrator");
    expect(lastToolResult(s.model.requests[2]!.messages)).toBe(`narrator, which agent_message reaches as ${narratorStarted?.agent?.id}, wrote the part reply: part 1 of 1 of this turn's reply draft, kept whole in sessions/s1/turns/t1/output/draft/01-reply.md. It reads:\n\n has not come, Wren says, and turns back to the brass.`);
    expect(narratorStarted?.parent).toEqual({ agent: s.trace.of("run_started")[0]!.agent!.id, run: s.trace.of("run_started")[0]?.run, call: "call_1_1" });
  });

  test("draft first, under a rule on the reply that names the narrator: the rule sees the draft as it is written, the phrase never reaches the lead, and the narrator goes on under the rule's text", async () => {
    const rule = "Fixture rule: that phrase is worn out. Say it another way.";
    const s = (open = await stage({
      drafted: true,
      files: {
        ".rules/fixture-shiver.md": `---\ndescription: Fixture - no shivers.\nagents: [author, narrator]\ncondition: shiver down\nscope: [reply]\n---\n${rule}\n`,
        ".agents/narrator.md": "---\nname: narrator\ndescription: Fixture narrator.\nmodel: default\ntools: []\nreads: [WRITING]\ngiven: [prompt:*, brief]\nlimits: { calls: 2 }\n---\nFixture narrator: write the reply from the brief.\n",
      },
      answers: [
        { pieces: [{ call: "write_reply", args: { brief: BRIEF } }] },
        { pieces: [{ text: "Wren turns. A shiver down her spine" }, { text: " as she says it." }] },
        { pieces: [{ text: "Wren turns and says it plainly." }] },
        { pieces: [{ call: "reply_release", args: {} }] },
        { pieces: [{ text: "Released." }] },
      ],
    }));

    const { outcome, sink } = await s.turn(request("t1"));

    expect(outcome).toMatchObject({ status: "released", form: "narrator", reply: "Wren turns and says it plainly." });
    expect(sink.text).toBe("Wren turns and says it plainly.");
    expect(s.model.requests).toHaveLength(5);
    expect(s.trace.of("rule_fired").map((record) => [record.agent?.definition, record.event.firing.rule, record.event.firing.action, record.event.firing.dropped])).toEqual([["narrator", "fixture-shiver", "cut", "Wren turns. A shiver down her spine"]]);
    // Nothing of the draft had been shown, so the narrator goes on under the rule's text alone.
    expect(textOf(s.model.requests[2]!.messages.at(-1)!)).toBe(rule);
    expect(lastToolResult(s.model.requests[3]!.messages)).toEndWith("It reads:\n\nWren turns and says it plainly.");
  });

  test("draft first, when the narrator's call fails: the lead is told, in the file's line for a failed call, that it gave no reply; the error's own words go to the log; and the turn goes on", async () => {
    const s = (open = await stage({
      drafted: true,
      answers: [
        { pieces: [{ call: "write_reply", args: { brief: BRIEF } }] },
        { pieces: [{ text: "The boat" }], end: { error: "400: Fixture: the request was refused." } },
        { pieces: [{ text: "<reply>No boat tonight.</reply>" }] },
      ],
    }));

    const { outcome, sink } = await s.turn(request("t1"));

    expect(outcome).toMatchObject({ status: "released", form: "tags", reply: "No boat tonight." });
    expect(sink.text).toBe("No boat tonight.");
    const notices = await loadGuidance(s.env.files, request("t1").scope).part("tool-notices");
    const line = notices?.format === "lines" ? notices.line("not_written", { writer: "narrator", failed: true }) : undefined;
    expect(line).toBeDefined();
    expect(lastToolResult(s.model.requests[2]!.messages)).toBe(line!);
    expect(line).not.toContain("Fixture: the request was refused.");
    expect(s.logged).toContainEqual(expect.objectContaining({ level: "warn", fields: expect.objectContaining({ writer: "narrator", error: "400: Fixture: the request was refused." }) }));
  });

  test("live: the narrator's words reach the player as they are written, and the lead's next message after the hand-over ends the turn; three calls", async () => {
    const more = gate();
    const s = (open = await stage({
      drafted: true,
      answers: [
        { pieces: [{ call: "write_reply", args: { brief: BRIEF, live: true } }] },
        { pieces: [{ text: "Not yet," }, { hold: more }, { text: " Wren says." }] },
        { pieces: [{ text: "Done." }] },
      ],
    }));
    const sink = new WatchedSink(s.clock);

    const turn = s.turn(request("t1"), sink);
    await sink.until(() => sink.text !== "");
    await s.clock.idle();
    expect(sink.text).toBe("Not yet,");
    more.open();
    const { outcome } = await turn;

    expect(outcome).toMatchObject({ status: "released", form: "narrator-live", reply: "Not yet, Wren says." });
    expect(s.model.requests).toHaveLength(3);
    expect(sink.pieces.map((piece) => piece.text)).toEqual(["Not yet,", " Wren says."]);
    const released = s.told.find((told) => told.kind === "released")?.payload;
    expect(released).toMatchObject({ form: "narrator-live", by: { definition: "narrator" }, length: "Not yet, Wren says.".length });
  });

  test("live: a narrator that holds skill_load loads a skill its header lists and then writes; the line it wrote before the call never reaches the player, and the reply streams and is released whole", async () => {
    const more = gate();
    const narrator = "---\nname: narrator\ndescription: Fixture narrator.\nmodel: default\ntools: [skill_load]\nskills: { \"*\": listed }\ngiven:\n  - prompt:*\n  - brief\nlimits: { calls: 3 }\n---\nFixture narrator: you write the reply.\n";
    const s = (open = await stage({
      drafted: true,
      files: { ".agents/narrator.md": narrator, ".skills/fixture-dialogue/SKILL.md": "---\nname: fixture-dialogue\ndescription: Fixture - how a character's words are set down.\n---\nFixture body: each line of speech on its own.\n" },
      answers: [
        { pieces: [{ call: "write_reply", args: { brief: BRIEF, live: true } }] },
        { pieces: [{ text: "I will read the dialogue skill first." }, { call: "skill_load", args: { name: "fixture-dialogue" }, id: "s-1" }] },
        { pieces: [{ text: "Not yet, Wren says. The tide is out. " }, { hold: more }, { text: "The boat is late." }] },
        { pieces: [{ text: "Done." }] },
      ],
    }));
    const sink = new WatchedSink(s.clock);

    const turn = s.turn(request("t1"), sink);
    await sink.until(() => sink.text !== "");
    await s.clock.idle();
    // Streamed: the reply's first sentences are with the player while the writer still writes.
    expect(sink.text.startsWith("Not yet, Wren says.")).toBe(true);
    more.open();
    const { outcome } = await turn;

    const reply = "Not yet, Wren says. The tide is out. The boat is late.";
    expect(outcome).toMatchObject({ status: "released", form: "narrator-live", reply });
    expect(sink.text).toBe(reply);
    // Its opening lists the skill, and the call gave its text back before it wrote.
    expect(s.model.requests[1]!.messages.some((message) => textOf(message).includes("fixture-dialogue"))).toBe(true);
    expect(lastToolResult(s.model.requests[2]!.messages)).toContain("Fixture body: each line of speech on its own.");
  });
});

describe("one reply per generation", () => {
  test("a second release is answered with the plain line, and nothing more reaches the chat", async () => {
    const s = (open = await stage({
      drafted: true,
      files: { "chats/wren-hale/lighthouse/persistent-workspace/draft.md": "A second telling.\n" },
      answers: [
        { pieces: [{ text: "<reply>No boat tonight.</reply>" }, { call: "reply_release", args: { path: "persistent-workspace/draft.md", closing: true } }] },
        { pieces: [{ text: "Understood." }] },
      ],
    }));

    const { outcome, sink } = await s.turn(request("t1"));

    expect(outcome).toMatchObject({ status: "released", form: "tags", reply: "No boat tonight." });
    expect(sink.text).toBe("No boat tonight.");
    // The answer was not clean, so the lead got a call to read it.
    expect(s.model.requests).toHaveLength(2);
    expect(lastToolResult(s.model.requests[1]!.messages)).toBe(SECOND);
  });

  test("a second reply in tags is not shown, and the lead is told so with the plain line", async () => {
    const s = (open = await stage({
      drafted: true,
      answers: [
        { pieces: [{ text: "<reply>No boat tonight.</reply>" }, { call: "todo", args: { items: [{ text: "check the log", done: false }] } }] },
        { pieces: [{ text: "<reply>On second thought, a boat.</reply>" }] },
        { pieces: [{ text: "Understood." }] },
      ],
    }));

    const { outcome, sink } = await s.turn(request("t1"));

    expect(outcome.status).toBe("released");
    expect(sink.text).toBe("No boat tonight.");
    expect(s.model.requests).toHaveLength(3);
    const told = s.model.requests[2]!.messages.at(-1)!;
    expect(told.role).toBe("user");
    expect(textOf(told)).toBe(SECOND);
  });

  test("two-step: text with no call after the reply went out is working text, as after a tagged reply's closing tag: never shown, and the run ends on it", async () => {
    const s = (open = await stage({
      config: "reply:\n  form: two-step\n",
      files: { "chats/wren-hale/lighthouse/persistent-workspace/draft.md": "Wren shakes her head.\n" },
      answers: [
        // The reply goes out as a file; the message after it, text with no call, is the lead's working text.
        { pieces: [{ call: "reply_release", args: { path: "persistent-workspace/draft.md" } }] },
        { pieces: [{ text: "On second thought, a boat." }] },
        { pieces: [{ text: "Understood." }] },
      ],
    }));

    const { outcome, sink } = await s.turn(request("t1", { lead: "lead" }));

    expect(outcome).toMatchObject({ status: "released", form: "file", reply: "Wren shakes her head.\n" });
    expect(sink.pieces.map((piece) => piece.text)).toEqual(["Wren shakes her head.\n"]);
    expect(s.model.requests).toHaveLength(2);
  });
});
