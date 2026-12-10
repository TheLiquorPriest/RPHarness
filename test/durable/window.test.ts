// An agent's window on the seat (build 2's design, §8 S6): a run that let go of a result, brought it
// back and handed
// off is killed while its next request is out, its work empty (the handoff's window stands in place
// of all of it); opened again, with what its window kept read back from its conversation's record as
// a job carried on reads it, the run goes on and makes that request again as it was cut off: the
// opening block, the handoff's note and what it kept whole, and nothing else of the work before. The
// process killed is this file run again. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { ResetEntry, SystemEntry } from "@earendil-works/pi-durable";
import type { JsonObject } from "../../src/contract";
import { WINDOW } from "../../src/durable/edits";
import { Seat } from "../../src/durable/seat";
import { entriesOf, INPUT } from "../../src/durable/view";
import { type WorkMaker, type LoopTool, RunTrace } from "../../src/loop";
import { type KeptWindow, Window, type WindowAsk, type WindowWords } from "../../src/loop/window";
import { type Answer, FakeClock, rigAgent, said, scope, terms, textOf, TraceRecorder, user } from "../loop/support";
import { CHAT, request, stage, stageAt, USER, WatchedSink } from "../harness/support";

const agent = { id: "scout-1", definition: "scout" };
const OPENING = "Fixture opening: you read the harbour's records.";
const LORE = "The drowned bell lies under the harbour; it rings in storms.";
const BRIEF = `Fixture brief: find out whether the supply boat came.\n\n${LORE}`;
const TIDES = `Fixture tide table: ${"high water at six, low water at noon; ".repeat(12)}`;
const WEATHER = `Fixture weather: ${"a gale from the west, rain by night; ".repeat(12)}`;
const NOTE = "Fixture note: the tides are kept; the weather can go.";

/** The fixture's words: a thing let go is one bracketed line, a kept thing a heading over its text. */
const WORDS: WindowWords = {
  line: (name, fields) => (name === "line" ? `[let go: ${String(fields["name"])}, ${String(fields["tokens"])} tokens]` : name === "note_line" ? `[let go: ${String(fields["name"])}; note: ${String(fields["note"])}]` : undefined),
  kept: (fields) => {
    const things = Array.isArray(fields["things"]) ? (fields["things"] as JsonObject[]) : [];
    const note = typeof fields["note"] === "string" ? [`Note: ${fields["note"]}`] : [];
    return [...note, ...things.map((thing) => `## ${String(thing["name"])}\n\n${String(thing["text"])}`)].join("\n\n");
  },
};

const call = (name: string, id: string, args: JsonObject = {}): Answer => ({ pieces: [{ call: name, args, id }] });

function open(file: string): Promise<Seat> {
  return Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
}

/** The scout on a seat's loop, over its brief, with `look`, `weather` and `window`; `kept`, what its window kept before. */
async function scout(loop: WorkMaker, answers: readonly Answer[], kept: KeptWindow | undefined) {
  const brief = { role: "user", content: BRIEF, timestamp: 0 } as Message;
  const start = BRIEF.indexOf(LORE);
  const clock = new FakeClock();
  const recorder = new TraceRecorder();
  const trace = new RunTrace(recorder, scope, "run-1", clock);
  const window = new Window(
    { agent, trace, ratio: () => terms.charsPerToken, pictureTokens: () => terms.pictureTokens, weights: () => ({ cached: 0.1, write: 1.25 }), words: async () => WORDS },
    [{ message: brief, part: "brief" }],
    [{ name: "lore:bell", kind: "lore", what: { title: "The drowned bell" }, places: [{ message: brief, ranges: [[start, start + LORE.length]] }] }],
    kept,
  );
  const windowTool: LoopTool = {
    name: "window",
    description: "Fixture window.",
    parameters: { type: "object", properties: { letGo: { type: "array" }, bringBack: { type: "array" }, handoff: { type: "object" } } },
    run: async (args, ctx) => {
      const given = args as Partial<WindowAsk>;
      const outcome = await window.ask({ letGo: given.letGo ?? [], bringBack: given.bringBack ?? [], ...(given.handoff !== undefined ? { handoff: given.handoff } : {}) }, ctx.callId);
      // A handoff is Pi's own, as the harness's `window` gives it: the fresh window's text.
      const handed = outcome.handoff !== undefined ? window.handedText() : undefined;
      return { ...said(JSON.stringify(outcome)), ...(handed !== undefined ? { handoff: handed } : {}) };
    },
  };
  const look: LoopTool = { name: "look", description: "Fixture look.", parameters: { type: "object", properties: {} }, run: async () => said(TIDES) };
  const weather: LoopTool = { name: "weather", description: "Fixture weather.", parameters: { type: "object", properties: {} }, run: async () => said(WEATHER) };
  return await rigAgent(agent, answers, { clock, recorder, trace, instructions: OPENING, context: [brief], tools: [look, weather, windowTool], point: window.point(), loop });
}

/** Each message of a request as role and text. */
function shown(request: { messages: Message[] }): [string, string][] {
  return request.messages.map((message) => [message.role, textOf(message)]);
}

if (process.env.WINDOW_CHILD !== undefined) {
  // The process that is killed: it lets go of the weather, brings it back, hands off keeping the tides, and waits in the request after, having written that request.
  const file = process.env.WINDOW_CHILD;
  const seat = await open(file);
  const loop = await seat.loop(await seat.conversation(agent.id, BACKGROUND_CONTEXT), { fresh: true }, BACKGROUND_CONTEXT);
  const rig = await scout(
    loop,
    [
      call("look", "c1"),
      call("weather", "c2"),
      call("window", "w1", { letGo: [{ name: "call:c2" }] }),
      call("window", "w2", { bringBack: ["call:c2"] }),
      call("window", "w3", { handoff: { note: NOTE, keep: ["call:c1"] } }),
      async (request) => {
        await writeFile(`${file}.request.json`, JSON.stringify(shown(request)));
        process.stdout.write("asked\n");
        return new Promise(() => undefined);
      },
    ],
    undefined,
  );
  void rig.runner.start({ messages: [user("Go.")] });
} else {
  let seat: Seat | undefined;
  let dir: string | undefined;
  afterEach(async () => {
    await seat?.close();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    seat = undefined;
    dir = undefined;
  });

  test("a run killed after a let-go, a bring-back and a handoff goes on when its database is opened again, its next request the one cut off: the opening, the note and what it kept, and nothing else of the work; its record holds the let-go and the bring-back as edits of the answer's entry", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-window-"));
    const file = join(dir, "sessions", "s1", "rph.sqlite");
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, WINDOW_CHILD: file }, stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("asked")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    child.kill(9);
    await child.exited;
    expect(heard).toContain("asked");
    const cutOff = JSON.parse(await readFile(`${file}.request.json`, "utf8")) as [string, string][];
    expect(cutOff.map(([, text]) => text).join("\n")).not.toContain(WEATHER);
    expect(cutOff.some(([, text]) => text.includes(NOTE) && text.includes(TIDES))).toBe(true);

    seat = await open(file);
    const conversation = await seat.conversation(agent.id, BACKGROUND_CONTEXT);
    const kept = await seat.windowKept(conversation, undefined, BACKGROUND_CONTEXT);
    // The weather's answer let go, then brought back: its entry's first two changes in the record, the first its line, the second the answer whole.
    const handle = await seat.harness.conversation(conversation, BACKGROUND_CONTEXT);
    const entries = await entriesOf(handle!, BACKGROUND_CONTEXT);
    const answer = entries.find((entry) => entry.kind === "pi.tool-result" && entry.model?.[0]?.role === "toolResult" && entry.model[0].toolCallId === "c2");
    const changes = entries.flatMap((entry) => (entry.kind === WINDOW ? (entry.edits ?? []) : [])).filter((edit) => edit.target === answer?.id);
    expect(changes.slice(0, 2).map((edit) => (edit.action === "replace" ? edit.messages.map(textOf).join("").includes(WEATHER) : "omit"))).toEqual([false, true]);
    // The handoff is Pi's own reset head entry holding the fresh window, with no sync edits over what came before.
    const reset = entries.findLast((entry) => entry.kind === ResetEntry.kind);
    expect(reset).toBeDefined();
    expect(reset?.head).toBe(reset?.id);
    const handed = reset?.model?.map(textOf).join("") ?? "";
    expect(handed).toContain(NOTE);
    expect(handed).toContain(TIDES);
    expect(handed).not.toContain(WEATHER);
    const afterReset = entries.filter((entry) => entry.id > (reset?.id ?? 0) && entry.kind === WINDOW);
    expect(afterReset.length).toBeGreaterThan(0);
    expect(afterReset.flatMap((entry) => entry.edits ?? [])).toEqual([]);
    const rig = await scout(await seat.loop(conversation, { fresh: false }, BACKGROUND_CONTEXT), [call("window", "w4", { bringBack: ["call:c2"] }), { pieces: [{ text: "The boat came at six." }] }], kept);
    const outcome = await rig.runner.start({ resume: true }).done;

    expect(outcome).toMatchObject({ status: "done", text: "The boat came at six." });
    const [again, broughtBack] = rig.scripted.requests;
    expect(shown(again!)).toEqual(cutOff);
    // A pre-handoff item still comes back whole after the restart.
    expect(shown(broughtBack!).map(([, text]) => text).join("\n")).toContain(WEATHER);
  });

  test("a lead's turn and a talk both write Pi's reset head on handoff, and a talk brings back a pre-handoff item after a restart", async () => {
    const place = "chats/wren-hale/lighthouse/persistent-workspace/";
    const files: Record<string, string> = {
      ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [window, file_read]\n---\nFixture keeper: answer between <reply> and </reply>.\n",
      ".agents/talker.md": "---\nname: talker\ndescription: Fixture talker.\nmodel: default\ntools: [window, file_read]\n---\nFixture talker: keep the log.\n",
      [`${place}tides.md`]: `${TIDES}\n`,
      [`${place}weather.md`]: `${WEATHER}\n`,
    };
    const leadAnswers: Answer[] = [
      call("file_read", "l1", { path: "persistent-workspace/tides.md" }),
      call("file_read", "l2", { path: "persistent-workspace/weather.md" }),
      call("window", "lw1", { handoff: { note: NOTE, keep: ["call:l1"] } }),
      { pieces: [{ text: "<reply>High water at six.</reply>" }] },
    ];
    const s = await stage({ durable: true, files, answers: leadAnswers });
    dir = s.dir;
    try {
      const { outcome } = await s.turn(request("t1", { lead: "keeper" }));
      expect(outcome.status).toBe("released");
      const postHandoff = s.model.requests.at(-1)!;
      const joined = postHandoff.messages.map(textOf).join("\n");
      expect(joined).toContain(NOTE);
      expect(joined).toContain(TIDES.trim());
      expect(joined).not.toContain(WEATHER.trim());
      await s.harness.close();
      await s.host.close();

      // Verify Pi's reset head in the lead's conversation record.
      const dbFile = join(dir, "files", "chats", "wren-hale", "lighthouse", "rph.sqlite");
      seat = await open(dbFile);
      const leadId = await seat.find("s1", BACKGROUND_CONTEXT);
      expect(leadId).toBeDefined();
      const leadHandle = await seat.harness.conversation(leadId!, BACKGROUND_CONTEXT);
      const leadEntries = await entriesOf(leadHandle!, BACKGROUND_CONTEXT);
      const leadReset = leadEntries.findLast((entry) => entry.kind === ResetEntry.kind);
      expect(leadReset).toBeDefined();
      expect(leadReset?.head).toBe(leadReset?.id);
      expect(leadReset?.model?.map(textOf).join("")).toContain(NOTE);
      expect(leadReset?.model?.map(textOf).join("")).toContain(TIDES.trim());
      await seat.close();
      seat = undefined;

      // Talk handoff in one process, then restart and bring back the dropped pre-handoff item.
      const thread = { user: USER, chat: CHAT, session: "talk-handoff" };
      const s1 = await stageAt(dir, {
        durable: true,
        files,
        answers: [
          call("file_read", "t1", { path: "persistent-workspace/tides.md" }),
          call("file_read", "t2", { path: "persistent-workspace/weather.md" }),
          call("window", "tw1", { handoff: { note: NOTE, keep: ["call:t1"] } }),
          { pieces: [{ text: "Kept the tides." }] },
        ],
      });
      try {
        const sink1 = new WatchedSink();
        await s1.harness.talk!(thread, "talker", "Read both and hand off.", sink1);
        expect(sink1.text).toBe("Kept the tides.");
        await s1.harness.close();
      } finally {
        await s1.harness.close();
        await s1.host.close();
      }

      seat = await open(dbFile);
      const talkId = await seat.find("talk:talk-handoff:talker", BACKGROUND_CONTEXT);
      expect(talkId).toBeDefined();
      const talkHandle = await seat.harness.conversation(talkId!, BACKGROUND_CONTEXT);
      const talkEntries = await entriesOf(talkHandle!, BACKGROUND_CONTEXT);
      const talkReset = talkEntries.findLast((entry) => entry.kind === ResetEntry.kind);
      expect(talkReset).toBeDefined();
      expect(talkReset?.head).toBe(talkReset?.id);
      expect(talkReset?.model?.map(textOf).join("")).toContain(NOTE);
      expect(talkReset?.model?.map(textOf).join("")).toContain(TIDES.trim());
      await seat.close();
      seat = undefined;

      const s2 = await stageAt(dir, {
        durable: true,
        files,
        answers: [call("window", "tw2", { bring_back: ["call:t2"] }), { pieces: [{ text: "Gale from the west." }] }],
      });
      try {
        const sink2 = new WatchedSink();
        await s2.harness.talk!(thread, "talker", "Bring back the weather.", sink2);
        expect(sink2.text).toBe("Gale from the west.");
        const [firstAfter, afterBringBack] = s2.model.requests;
        expect(firstAfter!.messages.map(textOf).join("\n")).toContain(NOTE);
        expect(firstAfter!.messages.map(textOf).join("\n")).toContain(TIDES.trim());
        expect(firstAfter!.messages.map(textOf).join("\n")).not.toContain(WEATHER.trim());
        expect(afterBringBack!.messages.map(textOf).join("\n")).toContain(WEATHER.trim());
        await s2.harness.close();
      } finally {
        await s2.harness.close();
        await s2.host.close();
      }
    } finally {
      await s.harness.close();
      await s.host.close();
    }
  });

  test("an at-hand item is not a prompt section: bring_back answers back_after, keeps the at-hand line untouched at start (preserving the cached prefix), lays the item whole after work as rph.input, and let_go edits that entry with rph.window and survives a restart", async () => {
    const place = "chats/wren-hale/lighthouse/persistent-workspace/";
    const CHART = `Fixture chart: ${"the reef lies a cable east of the rock; ".repeat(24)}`.trim();
    const NAME = "given:file:persistent-workspace/chart.md";
    const files: Record<string, string> = {
      ".agents/talker.md": "---\nname: talker\ndescription: Fixture talker.\nmodel: default\ntools: [window]\ngiven: [\"at-hand:file:persistent-workspace/chart.md\"]\n---\nFixture talker: keep the chart at hand.\n",
      [`${place}chart.md`]: `${CHART}\n`,
    };
    const thread = { user: USER, chat: CHAT, session: "talk-at-hand" };
    const s1 = await stage({
      durable: true,
      files,
      answers: [
        call("window", "w1", { bring_back: [NAME] }),
        call("window", "w2", { let_go: [{ name: NAME, note: "reef noted" }] }),
        { pieces: [{ text: "Noted the reef." }] },
      ],
    });
    dir = s1.dir;
    try {
      const sink1 = new WatchedSink();
      await s1.harness.talk!(thread, "talker", "Check the chart, then let it go.", sink1);
      expect(sink1.text).toBe("Noted the reef.");

      const [r1, r2, r3] = s1.model.requests;
      // Start: at-hand line in fixed user context, NOT in system message.
      expect(textOf(r1!.messages[0]!)).not.toContain("chart.md");
      expect(r1!.messages.map(textOf).join("\n")).toContain(`At hand: ${NAME}`);
      expect(r1!.messages.map(textOf).join("\n")).not.toContain(CHART);

      // After bring_back: at-hand line untouched at start (entire prefix before tool_result holds byte-for-byte), tool answered with `back_after`, item laid whole after work in window-kept.md layout.
      expect(r2!.messages.slice(0, r1!.messages.length)).toEqual(r1!.messages);
      const w1Result = r2!.messages.find((m) => m.role === "toolResult" && m.toolCallId === "w1");
      expect(textOf(w1Result!)).toContain(`${NAME} comes back whole at your next call, after your work so far:`);
      expect(textOf(r2!.messages.at(-1)!)).toContain(`## ${NAME}\n\n${CHART}`);

      // After let_go with note: after-work rph.input replaced by note_line, while at-hand line at start stays untouched.
      expect(r3!.messages.map(textOf).join("\n")).not.toContain(CHART);
      expect(r3!.messages.map(textOf).join("\n")).toContain(`At hand: ${NAME}`);
      expect(r3!.messages.map(textOf).join("\n")).toContain(`Let go: ${NAME}`);
      expect(r3!.messages.map(textOf).join("\n")).toContain("reef noted");
      await s1.harness.close();
    } finally {
      await s1.harness.close();
      await s1.host.close();
    }

    // Verify durable Pi records: no chart section in SystemEntry, after-work copy stored as rph.input, let_go stored as rph.window edit targeting that rph.input.
    const dbFile = join(dir, "files", "chats", "wren-hale", "lighthouse", "rph.sqlite");
    seat = await open(dbFile);
    const talkId = await seat.find("talk:talk-at-hand:talker", BACKGROUND_CONTEXT);
    expect(talkId).toBeDefined();
    const handle = await seat.harness.conversation(talkId!, BACKGROUND_CONTEXT);
    const entries = await entriesOf(handle!, BACKGROUND_CONTEXT);
    for (const sys of entries.filter((e) => e.kind === SystemEntry.kind)) {
      expect(JSON.stringify(sys)).not.toContain("chart.md");
    }
    const backEntry = entries.find((e) => e.kind === INPUT && e.model?.some((m) => textOf(m).includes(`## ${NAME}`) && textOf(m).includes(CHART)) === true);
    expect(backEntry).toBeDefined();
    const letGoEdit = entries.flatMap((e) => (e.kind === WINDOW ? (e.edits ?? []) : [])).find((edit) => edit.target === backEntry?.id && edit.action === "replace");
    expect(letGoEdit).toBeDefined();
    if (letGoEdit?.action === "replace") {
      const editedText = letGoEdit.messages.map(textOf).join("");
      expect(editedText).toContain(`Let go: ${NAME}`);
      expect(editedText).toContain("reef noted");
    }
    await seat.close();
    seat = undefined;

    // After restart: bringing it back again restores that after-work rph.input cleanly while the at-hand line at start remains untouched.
    const s2 = await stageAt(dir, {
      durable: true,
      files,
      answers: [call("window", "w3", { bring_back: [NAME] }), { pieces: [{ text: "Reef verified again." }] }],
    });
    try {
      const sink2 = new WatchedSink();
      await s2.harness.talk!(thread, "talker", "Bring the chart back once more.", sink2);
      expect(sink2.text).toBe("Reef verified again.");
      const [afterRestart, restored] = s2.model.requests;
      expect(afterRestart!.messages.map(textOf).join("\n")).not.toContain(CHART);
      expect(afterRestart!.messages.map(textOf).join("\n")).toContain("reef noted");
      expect(restored!.messages.map(textOf).join("\n")).toContain(CHART);
      expect(restored!.messages.map(textOf).join("\n")).toContain(`At hand: ${NAME}`);
      await s2.harness.close();
    } finally {
      await s2.harness.close();
      await s2.host.close();
    }
  });
}
