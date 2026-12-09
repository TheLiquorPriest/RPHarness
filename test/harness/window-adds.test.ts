// Items whose copies add (`ContextBlock.adds`), on the folder host with a host's views in front of
// it: what reached a standing session since its last stretch is handed as it comes, and every earlier
// copy stays where it was laid, a thing of its own (`earlier:<n>:given:<name>`), while an item that
// is a state is still replaced. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { TurnEvents } from "../../src/contract";
import { type RecordedRequest, request, type Stage, stage, textOf, WatchedSink } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LEAD = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
const NEWS = "given:story:news";
const STATE = "given:story:state";
const NEWS_TEXTS = ["Fixture news one: a gull lands on the sill.", "Fixture news two: the bell rings twice.", "Fixture news three: a lamp goes out below."];
const STATE_TEXTS = ["Fixture state one: the gate is shut.", "Fixture state two: the gate is open.", "Fixture state three: the gate is barred."];

/** The views the host gives now: what reached the warden since it last worked (adds), and how things stand. */
const views: { news?: string; state?: string } = {};

/** The folder host, with the views of the story in front of it: news adds, the state does not. */
function withViews(inner: TurnEvents): TurnEvents {
  return {
    ...inner,
    async attachments(scope, agent, refs, moment) {
      await inner.attachments(scope, agent, refs, moment);
      return refs.flatMap((ref) => {
        if (ref.own) return [];
        if (ref.ref === "story:news" && views.news !== undefined) return [{ name: ref.ref, text: views.news, adds: true as const }];
        if (ref.ref === "story:state" && views.state !== undefined) return [{ name: ref.ref, text: views.state }];
        return [];
      });
    },
  };
}

async function newsStage(given: string[], answers: Parameters<typeof stage>[0]["answers"]) {
  const warden = `---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window]\ngiven: ${JSON.stringify(given)}\n---\nFixture warden: keep the door.\n`;
  const s = (open = await stage({ durable: true, files: { ".agents/chief.md": LEAD, ".agents/warden.md": warden }, events: withViews, answers }));
  const play = async (turn: string, parent: string | null) => {
    const req = request(turn, { lead: "chief", ...(parent !== null ? { parent } : {}) });
    await s.host.givePrompt(req.scope, { messages: req.prompt }, parent);
    expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
  };
  return { s, play };
}

function times(request: RecordedRequest, words: string): number {
  return request.messages.map((message) => textOf(message)).join("\n").split(words).length - 1;
}

function resultText(request: RecordedRequest, id: string): string | undefined {
  const found = request.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
  return found === undefined ? undefined : textOf(found);
}

/** The warden's requests since `from`. */
function warden(s: Stage, from: number): RecordedRequest[] {
  return s.model.requests.slice(from).filter((one) => textOf(one.messages[0]!).startsWith("Fixture warden"));
}

/** The answer to the call `id`, wherever it was made. */
function answered(s: Stage, id: string): string {
  return resultText(warden(s, 0).find((one) => resultText(one, id) !== undefined)!, id) ?? "";
}

const say = (n: string) => ({ pieces: [{ call: "say", args: { to: "@warden", text: `Fixture words ${n}.`, wait: true }, id: `s-${n}` }] });
const win = (args: object, id: string) => ({ pieces: [{ call: "window", args: args as never, id }] });
const end = (n: string) => [{ pieces: [{ text: `Fixture warden ${n}.` }] }, { pieces: [{ text: `<reply>Fixture reply ${n}.</reply>` }] }];

for (const restart of [false, true]) {
  test(`what reached a session is handed as it comes and every copy stays where it was laid, a thing of its own; how things stand is still replaced${restart ? "; a restart between stretches" : ""}`, async () => {
    const { s, play } = await newsStage(["story:news", "story:state"], [say("1"), ...end("1"), say("2"), ...end("2"), say("3"), win({}, "l-3"), ...end("3")]);
    let parent: string | null = null;
    for (const [at, n] of ["1", "2", "3"].entries()) {
      views.news = NEWS_TEXTS[at];
      views.state = STATE_TEXTS[at];
      await play(`t${n}`, parent);
      parent = `t${n}`;
      if (restart) await s.restart(true);
    }
    const last = warden(s, 0).at(-1)!;
    // Every piece of news once; the state as it stands now, the copies before it replaced.
    expect(NEWS_TEXTS.map((text) => times(last, text))).toEqual([1, 1, 1]);
    expect(STATE_TEXTS.map((text) => times(last, text))).toEqual([0, 0, 1]);
    expect(times(last, `${STATE} as it stood here`)).toBe(2);
    expect(times(last, `${NEWS} as it stood here`)).toBe(0);
    expect(s.trace.of("window").map((record) => record.event).filter((event) => event.kind === "window" && event.action === "replaced").flatMap((event) => (event.kind === "window" ? event.items.map((item) => item.id) : []))).toEqual([STATE, STATE]);
    // The list names each copy once, the earlier oldest first, then the newest.
    const listed = answered(s, "l-3").split("\n").filter((line) => line.includes("story:news"));
    expect(listed.map((line) => line.slice(0, line.indexOf(": ")))).toEqual([`earlier:1:${NEWS}`, `earlier:2:${NEWS}`, NEWS]);
    expect(listed.every((line) => line.endsWith("carried."))).toBe(true);
  });

  test(`an item that adds moves nothing before its newest copy: each stretch's first request begins with every message the stretch before sent${restart ? "; a restart between stretches" : ""}`, async () => {
    const { s, play } = await newsStage(["story:news"], [say("1"), ...end("1"), say("2"), ...end("2"), say("3"), ...end("3")]);
    let parent: string | null = null;
    const requests: RecordedRequest[][] = [];
    for (const [at, n] of ["1", "2", "3"].entries()) {
      views.news = NEWS_TEXTS[at];
      const from = s.model.requests.length;
      await play(`t${n}`, parent);
      parent = `t${n}`;
      requests.push(warden(s, from));
      if (restart) await s.restart(true);
    }
    for (const at of [1, 2]) {
      const before = requests[at - 1]!.at(-1)!.messages;
      expect(requests[at]![0]!.messages.slice(0, before.length)).toEqual(before);
    }
    expect(NEWS_TEXTS.map((text) => times(requests[2]![0]!, text))).toEqual([1, 1, 1]);
  });
}

test("a copy let go before the next came keeps its text: its line names it by its earlier name, and brought back by that name it is whole; the name it had brings the newest", async () => {
  const { s, play } = await newsStage(["story:news"], [
    say("1"),
    win({ let_go: [{ name: NEWS }] }, "g-1"),
    ...end("1"),
    say("2"),
    win({}, "l-2"),
    win({ bring_back: [NEWS] }, "b-2"),
    win({ bring_back: [`earlier:1:${NEWS}`] }, "e-2"),
    ...end("2"),
  ]);
  views.news = NEWS_TEXTS[0];
  await play("t1", null);
  views.news = NEWS_TEXTS[1];
  await play("t2", "t1");
  const [first] = warden(s, 4);
  // The line in the copy's place names it as it is now; its text is not laid.
  expect(times(first!, `Let go: earlier:1:${NEWS}`)).toBe(1);
  expect(times(first!, NEWS_TEXTS[0]!)).toBe(0);
  expect(times(first!, NEWS_TEXTS[1]!)).toBe(1);
  const listed = answered(s, "l-2").split("\n").filter((line) => line.includes("story:news"));
  expect(listed.map((line) => line.replace(/, age \d+/, ""))).toEqual([`earlier:1:${NEWS}: an item given by name, ${listed[0]!.match(/(\d+) tokens/)![1]} tokens, let go.`, `${NEWS}: an item given by name, ${listed[1]!.match(/(\d+) tokens/)![1]} tokens, carried.`]);
  // The name it had is the newest copy's, carried; its own name brings it back whole.
  expect(answered(s, "b-2")).toBe(`${NEWS} is not let go: it is carried whole.`);
  expect(answered(s, "e-2")).toContain(`earlier:1:${NEWS} comes back whole`);
  expect(NEWS_TEXTS.slice(0, 2).map((text) => times(warden(s, 0).at(-1)!, text))).toEqual([1, 1]);
});

test("after a handoff the next piece is laid once; the copy the handoff left is an earlier thing, gone, and comes back by its text", async () => {
  const { s, play } = await newsStage(["story:news"], [
    say("1"),
    win({ handoff: { note: "Fixture note: the gull and the sill.", keep: [] } }, "h-1"),
    ...end("1"),
    say("2"),
    win({}, "l-2"),
    win({ bring_back: [`earlier:1:${NEWS}`] }, "e-2"),
    ...end("2"),
  ]);
  views.news = NEWS_TEXTS[0];
  await play("t1", null);
  views.news = NEWS_TEXTS[1];
  await play("t2", "t1");
  const [first] = warden(s, 4);
  expect([times(first!, NEWS_TEXTS[0]!), times(first!, NEWS_TEXTS[1]!)]).toEqual([0, 1]);
  const listed = answered(s, "l-2").split("\n").filter((line) => line.includes("story:news"));
  expect(listed.map((line) => line.replace(/^(.*?):\s.*, (\S.*)$/, "$1 / $2"))).toEqual([`earlier:1:${NEWS} / not in your window since your handoff.`, `${NEWS} / carried.`]);
  const back = warden(s, 0).at(-1)!;
  expect([times(back, NEWS_TEXTS[0]!), times(back, NEWS_TEXTS[1]!)]).toEqual([1, 1]);
});
