// The calls that reach a standing session, and `say` (release 1.2.2's design, section 6.2): a
// `delegate`, a piece of `task` and an `agent_message` to a definition that stands are says that
// wait; a character's session is one key by its name or its id; words into a shared window go to its
// owner and writers, never back to the speaker; a one-off helper speaks only into windows; a header's
// `speaks:` narrows whom an agent speaks to; a question back comes marked. The sessions and the
// windows are fakes.
import { afterEach, describe, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { AgentRef, Receipt, ToolAdmission } from "../../src/contract";
import type { Say, SayAnswer, StandingApi } from "../../src/standing/api";
import type { SharedWindows } from "../../src/windows/api";
import { definition, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** A definition file with header lines the stage's helper does not write. */
function standing(name: string, model: string, extra: string[], body: string): string {
  return ["---", `name: ${name}`, `description: Fixture ${name}.`, `model: ${model}`, "tools: [ask_author]", "reads: []", "given: []", ...extra, "---", body, ""].join("\n");
}

const CHARACTER = standing("character", "char-model", ["standing: true", "lane: cast", "tier: cast"], "Fixture character: you are {{plays}}.");
const GM = standing("gm", "gm-model", ["standing: true"], "Fixture GM: rule.");

/** The chat's sessions, a fake: `gm` and Mara's (`character:c-12`, by her name or her id); every say recorded and answered by `answer`. */
function sessions(answer?: (say: Say) => SayAnswer): { api: StandingApi; said: Say[] } {
  const said: Say[] = [];
  const ids: Record<string, string> = { Mara: "c-12", "c-12": "c-12" };
  const api = {
    async route(_scope: unknown, definition: string, plays: string | undefined, caller: AgentRef) {
      const id = plays === undefined ? undefined : ids[plays];
      const key = definition === "gm" ? "gm" : definition === "character" && id !== undefined ? `character:${id}` : undefined;
      if (key === undefined || key === caller.key) return undefined;
      return { key, ...(id !== undefined ? { plays: { id, name: "Mara" } } : {}) };
    },
    async resolve(_scope: unknown, definition: string, plays: string | undefined) {
      const id = plays === undefined ? undefined : ids[plays];
      const key = definition === "gm" ? "gm" : definition === "character" && id !== undefined ? `character:${id}` : undefined;
      return key === undefined ? undefined : { key, ...(id !== undefined ? { plays: { id, name: "Mara" } } : {}) };
    },
    async say(say: Say): Promise<SayAnswer> {
      said.push(say);
      if (answer !== undefined) return answer(say);
      return say.wait ? { kind: "answered", by: typeof say.to === "string" ? say.to : "gm", stretch: "st-1", status: "done", words: "Fixture answer." } : { kind: "given", item: "i-1", became: "woken" };
    },
    async listen() {
      return [];
    },
  };
  return { api: api as unknown as StandingApi, said };
}

/** One shared window, `campfire`, a fake: Mara's session owns it, the GM's writes in it, and the lead's helpers are readers; its `say` names every member session but the speaker as Mara's does not (the team must leave the speaker out itself). */
function campfire(): { windows: SharedWindows; lines: string[] } {
  const lines: string[] = [];
  const windows = {
    async say(_by: AgentRef | { owner: true }, name: string, text: string) {
      if (name !== "campfire") return { refused: "no_window", window: name };
      lines.push(text);
      return { line: `l${lines.length}`, hear: ["character:c-12", "gm"], members: { owner: "@character:c-12", writers: ["@gm"], readers: [] } };
    },
    role: (_agent: AgentRef, name: string) => (name === "campfire" ? "writer" : undefined),
    async text() {
      return undefined;
    },
  };
  return { windows: windows as unknown as SharedWindows, lines };
}

function toolResults(messages: readonly Message[]): string[] {
  return messages.filter((message) => message.role === "toolResult").map(textOf);
}

describe("calls that reach a standing session", () => {
  test("delegate, a task piece and agent_message to a definition that stands are says that wait, Mara by name and by id one key", async () => {
    const fake = sessions();
    const s = (open = await stage({
      files: { ".agents/lead.md": definition("lead", { model: "lead-model", tools: ["delegate", "task", "agent_message", "say"] }, "Fixture lead."), ".agents/character.md": CHARACTER, ".agents/gm.md": GM },
      team: { standing: fake.api },
      models: {
        "lead-model": [
          {
            pieces: [
              { call: "delegate", args: { agent: "character", plays: "Mara", brief: "Open the gate." }, id: "d-1" },
              { call: "task", args: { pieces: [{ agent: "character", plays: "c-12", brief: "Look at the road." }] }, id: "t-1" },
              { call: "agent_message", args: { agent: "@gm", message: "Rule on the gate." }, id: "m-1" },
              { call: "say", args: { to: "@character:Mara", text: "The bell rings." }, id: "s-1" },
            ],
          },
          { pieces: [{ text: "Done." }] },
        ],
        "char-model": [],
        "gm-model": [],
      },
    }));
    const outcome = await (await s.play("We wait at the gate.")).done;
    expect(outcome.status).toBe("done");
    // No agent was started: each call was said to the session.
    expect(s.models["char-model"]?.requests).toHaveLength(0);
    // The calls of one message run at once: each is found by its words.
    const to = (words: string): Say | undefined => fake.said.find((one) => one.text.includes(words));
    expect(fake.said).toHaveLength(4);
    expect([to("Open the gate."), to("Look at the road."), to("Rule on the gate."), to("The bell rings.")].map((one) => [one?.to, one?.wait, one?.wake])).toEqual([
      ["character:c-12", true, true],
      ["character:c-12", true, true],
      ["gm", true, true],
      ["character:c-12", false, true],
    ]);
    expect(to("Rule on the gate.")?.text).toBe("Rule on the gate.");
    // The lead here has no key: it speaks as a job's first agent does, to any session.
    expect(to("The bell rings.")?.from).toEqual({ helper: expect.objectContaining({ definition: "lead" }) });
    const answers = toolResults(s.models["lead-model"]?.requests[1]?.messages ?? []);
    expect(answers[0]).toContain("@character:c-12");
    expect(answers[0]).toContain("Fixture answer.");
    expect(answers[1]).toContain("Fixture answer.");
    // Each say is traced on the speaker's record, with its call.
    const spoke = s.trace.records.flatMap((record) => ("event" in record && record.event.kind === "spoke" ? [record.event] : []));
    expect(spoke.map((event) => event.callId).sort()).toEqual(["d-1", "m-1", "s-1", "t-1"]);
  });

  test("a question back is marked, words into a window never wake their speaker, a helper speaks to sessions its speaks: allows and is heard in its window, and speaks: narrows", async () => {
    const fake = sessions((say) => (typeof say.to !== "string" ? { kind: "window", window: say.to.window, answers: [] } : say.wait ? { kind: "asked", by: say.to, words: "Which gate?" } : { kind: "given", item: "i-2", became: "woken" }));
    const room = campfire();
    const s = (open = await stage({
      files: {
        ".agents/lead.md": ["---", "name: lead", "description: Fixture lead.", "model: lead-model", "tools: [delegate, say]", "reads: []", "given: []", 'speaks: ["@character:*", campfire]', "---", "Fixture lead.", ""].join("\n"),
        ".agents/scout.md": ["---", "name: scout", "description: Fixture scout.", "model: scout-model", "tools: [say]", "reads: []", "given: []", 'speaks: ["@character:*", campfire]', "---", "Fixture scout.", ""].join("\n"),
        ".agents/character.md": CHARACTER,
        ".agents/gm.md": GM,
      },
      team: { standing: fake.api, sharedWindows: room.windows },
      lead: { key: "gm" },
      models: {
        "lead-model": [
          {
            pieces: [
              { call: "say", args: { to: "@character:Mara", text: "Open it.", wait: true }, id: "s-1" },
              { call: "say", args: { to: "campfire", text: "Speak, each of you.", wait: true, wake: true }, id: "s-2" },
              { call: "say", args: { to: "@author", text: "Not allowed." }, id: "s-3" },
              { call: "delegate", args: { agent: "scout", brief: "Report." }, id: "d-1" },
            ],
          },
          { pieces: [{ text: "Done." }] },
        ],
        "scout-model": [
          {
            pieces: [
              { call: "say", args: { to: "@character:Mara", text: "Psst." }, id: "h-1" },
              { call: "say", args: { to: "@author", text: "Not allowed from scout." }, id: "h-2" },
              { call: "say", args: { to: "campfire", text: "I see smoke.", wake: false }, id: "h-3" },
            ],
          },
          { pieces: [{ text: "Reported." }] },
        ],
        "char-model": [],
        "gm-model": [],
      },
    }));
    const played = await s.play("We wait at the gate.");
    const outcome = await played.done;
    expect(outcome.status).toBe("done");
    const lead = s.models["lead-model"]?.requests[1]?.messages.filter((message) => message.role === "toolResult") ?? [];
    expect(textOf(lead[0] ?? { content: "" })).toContain("Which gate?");
    // The lead is gm here, and a member of the window: its words go to the window's other session alone.
    const intoWindow = fake.said.filter((one) => typeof one.to !== "string");
    expect(intoWindow[0]?.to).toEqual({ window: "campfire", hear: ["character:c-12"] });
    expect(intoWindow[0]?.wake).toBe(true);
    // `speaks:` names no @author.
    expect(textOf(lead[2] ?? { content: "" })).toContain("You do not speak to @author");
    expect(fake.said.some((one) => one.to === "author")).toBe(false);
    // Under 4.47 (f), the scout helper reaches Mara's session (allowed by `speaks:`), is refused @author, and lands its non-waking line in campfire without waking anyone.
    const scout = toolResults(s.models["scout-model"]?.requests[1]?.messages ?? []);
    expect(scout[0]).toContain("@character:c-12 has your words.");
    expect(scout[1]).toContain("You do not speak to @author");
    expect(scout[2]).toContain("Your words are in campfire (l2); no member was woken by them.");
    expect(fake.said.find((one) => one.text === "Psst.")).toMatchObject({ to: "character:c-12", from: { helper: expect.objectContaining({ definition: "scout" }) } });
    expect(room.lines).toEqual(["Speak, each of you.", "I see smoke."]);
    expect(intoWindow).toHaveLength(1);

    const admission = { op: "private-operation" } as ToolAdmission;
    const receipt: Receipt = { op: admission.op, index: 0, seq: "9", attempt: "one", state: "committed",
      changes: [], resultRefs: [], prior: [] };
    let replay = false;
    let allowed = true;
    room.windows.forCall = actual => {
      expect(actual).toBe(admission);
      return { ...room.windows, delivery: async () => allowed, say: async () => ({
        receipt, replay, line: "l3", hear: ["character:c-12"], members: { owner: "@character:c-12", writers: ["@gm"], readers: [] },
      }) };
    };
    const send = () => played.team.say({ to: "campfire", text: "one", attach: [] }, {
      scope: { user: "fixture", chat: "chat", session: "s1" }, agent: played.lead, run: played.run, callId: "say",
      onUpdate() {}, signal: new AbortController().signal, admission,
    });
    const before = fake.said.length;
    expect((await send()).receipts).toEqual([receipt]);
    expect(fake.said.length).toBe(before + 1);
    replay = true;
    const recovered = await send();
    expect(recovered.receipts).toEqual([receipt]);
    expect(recovered.error).toBeUndefined();
    expect(JSON.stringify([recovered.content, recovered.data, recovered.details])).not.toContain(admission.op);
    replay = false;
    allowed = false;
    expect((await send()).receipts).toEqual([receipt]);
    expect(fake.said.length).toBe(before + 1);
  });
});

test("a committed window wait keeps a single receipt on immediate, vanished, failed and cancelled delivery", async () => {
  const { api } = sessions();
  const { windows } = campfire();
  const receipt: Receipt = { op: "window", index: 0, seq: "2", attempt: "first", state: "committed",
    changes: [], resultRefs: [], prior: [] };
  const key = "character:c-12";
  const ready = Promise.withResolvers<void>();
  const parked = Promise.withResolvers<void>();
  const results = new Map<string, readonly Receipt[] | undefined>();
  const cases = ["empty", "gone", "failed", "cancel"];
  windows.forCall = () => ({ ...windows, delivery: async () => true, say: async () => ({
    receipt, line: "l1", hear: [key], members: { owner: "@character:c-12", writers: ["@gm"], readers: [] },
  }) });
  let dropped = 0;
  api.prepareParkedSay = async ({ text, callerConversation: conversation, requestId }) => {
    if (text === "empty") return { kind: "immediate", answer: { kind: "off", why: "no-session" } };
    if (text === "failed") throw Error("lost");
    const direct = text === "cancel";
    return { kind: "park", callerKey: "gm", session: "s1", turn: "t1", window: "campfire",
      waitingOn: [key], directTargets: direct ? [key] : [], targets: direct ? [] : [{
        key, conversation, requestId, who: key, signalKey: "t:0",
        eligible: async () => false, drop() { dropped++; },
        data: { id: key, to: key, from: { owner: true }, text, attached: [], turn: "t1", wake: true, urgent: false, waits: true, at: 1 },
      }] };
  };
  const s = open = await stage({
    lead: { key: "gm" }, team: { standing: api, sharedWindows: windows },
    files: { ".agents/lead.md": definition("lead", { model: "lead-model", tools: ["say"] }, "A"),
      ".agents/character.md": CHARACTER, ".agents/gm.md": GM },
    models: { "lead-model": cases.map(id => async () => {
      await ready.promise;
      return { pieces: [{ call: "say", args: { to: "campfire", text: id, wake: true, wait: true }, id }] };
    }) },
  });
  const turn = await s.play("A");
  const say = turn.team.say.bind(turn.team);
  turn.team.say = async (call, ctx) => {
    const result = await say(call, ctx);
    results.set(ctx.callId, result.receipts);
    if (result.park) parked.resolve();
    return result;
  };
  ready.resolve();
  await Promise.race([parked.promise, turn.done]);
  turn.stop();
  await turn.done;
  expect(dropped).toBe(1);
  expect(Object.fromEntries(results)).toEqual(Object.fromEntries(cases.map(id => [id, [receipt]])));
});
