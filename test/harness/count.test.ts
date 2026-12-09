// The count (release 3.2.2's means, section 2.2): each call a provider reports is heard with the
// characters of what it was sent, as the estimate counts them, and the tokens it came to, what was
// read from the provider's cache and written to it included; a call that sent a picture is not heard.
// For every kind of agent the characters heard are those of the request its model received: a lead,
// a sub-agent, a fork on a seat and with none, a standing session's piece, a thread after a restart,
// and the request after a summary. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { RunScope } from "../../src/contract";
import { Ratios } from "../../src/model/ratio";
import { promptChars } from "../../src/model/tokens";
import type { Reply } from "../../src/testing/rig";
import { call, lead, LEDGER, LEDGER_PATH, PLACE, REPLY } from "./door-support";
import { CHAT, png, type RecordedRequest, request, type Stage, stage, USER, WatchedSink } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** Every call the ratios heard, as heard. */
class Heard extends Ratios {
  readonly calls: { connection: string; chars: number; tokens: number }[] = [];
  override heard(user: string, connection: string, chars: number, tokens: number, keep: number): void {
    this.calls.push({ connection, chars, tokens });
    super.heard(user, connection, chars, tokens, keep);
  }
}

/** An answer that reports `input` tokens sent. */
const reported = (reply: Reply, input = 1_000): Reply => ({ ...reply, usage: { input, output: 10 } });

/** Every request whose answer reported a count was heard, once, by its characters as the estimate counts them, and nothing else was: a kind of agent whose calls go unheard, or are heard twice, fails it. */
function heardOnce(heard: Heard, reported: readonly RecordedRequest[]): void {
  const order = (chars: readonly number[]): number[] => [...chars].sort((a, b) => a - b);
  expect(order(heard.calls.map((one) => one.chars))).toEqual(order(reported.map((req) => promptChars(req.messages).chars)));
}

test("a report is heard with what was read from the cache and written to it; a call that sent a picture is not heard", async () => {
  const heard = new Heard();
  const PICTURE = { type: "image" as const, data: Buffer.from(png(40, 30)).toString("base64"), mimeType: "image/png" };
  const s = (open = await stage({
    ratios: heard,
    files: { ".agents/chief.md": lead(["glance"]) },
    tools: { glance: { tier: "read", description: "Fixture glance at the harbor.", run: async () => ({ content: [PICTURE, { type: "text", text: "Fixture: the harbor at dusk." }] }) } },
    answers: [{ ...call("glance", {}, "g-1"), usage: { input: 100, cacheRead: 2_000, cacheWrite: 300, output: 5 } }, { ...REPLY, usage: { input: 100, cacheRead: 2_000, output: 5 } }],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  // The first is heard whole; the second carried the picture, and is not.
  expect(heard.calls).toEqual([{ connection: heard.calls[0]!.connection, chars: promptChars(s.model.requests[0]!.messages).chars, tokens: 2_400 }]);
});

test("a lead, a sub-agent and a fork, on a seat and with none: every call its provider reported is heard, once, by the characters its model received", async () => {
  const HELPER = "---\nname: helper\ndescription: Fixture helper.\nmodel: default\ntools: [file_read]\n---\nFixture helper: you read what you are asked.\n";
  for (const durable of [true, false]) {
    const heard = new Heard();
    const s = (open = await stage({
      durable,
      ratios: heard,
      files: { ".agents/chief.md": lead(["file_read", "delegate", "task"]), ".agents/helper.md": HELPER, [`${PLACE}ledger.md`]: LEDGER },
      answers: [
        reported(call("delegate", { agent: "helper", brief: "Fixture: read the ledger." }, "d-1")),
        reported(call("file_read", { path: LEDGER_PATH, start: 1, end: 3 }, "h-1")),
        reported({ pieces: [{ text: "Fixture: rope and tar." }] }),
        reported(call("task", { pieces: [{ brief: "Fixture: count the shelves.", fork: true, name: "count" }] }, "t-1")),
        reported({ pieces: [{ text: "Fixture: twelve." }] }),
        reported(REPLY),
      ],
    }));
    expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
    heardOnce(heard, s.model.requests);
    await s.close();
    open = undefined;
  }
});

test("a standing session's piece: every call its provider reported is heard, once, by the characters its model received", async () => {
  const heard = new Heard();
  let chief = 0;
  let watch = 0;
  const s = (open = await stage({
    durable: true,
    ratios: heard,
    files: { ".agents/chief.md": lead(["say"]), ".agents/watch.md": "---\nname: watch\ndescription: Fixture watch.\nmodel: default\nstanding: true\ntools: []\n---\nFixture watch: you keep your post.\n" },
    answers: Array(6).fill((req: RecordedRequest) => {
      if (req.messages.some((message) => message.role === "system" && JSON.stringify(message).includes("Fixture watch:"))) {
        watch += 1;
        return reported({ pieces: [{ text: "Fixture: all is quiet." }] });
      }
      chief += 1;
      return reported(chief === 1 ? call("say", { to: "@watch", text: "Fixture words: watch the shore." }, "s-1") : REPLY);
    }),
  }));
  await s.turn(request("t1", { lead: "chief" }));
  await s.trace.seen(() => s.trace.of("agent_ended").some((record) => record.agent?.key === "watch"));
  expect(watch).toBe(1);
  heardOnce(heard, s.model.requests);
});

test("a thread after a restart, and the request after a summary: every call its provider reported is heard, once, by the characters its model received", async () => {
  const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [file_read]\n---\nFixture keeper: you answer the user about the harbor.\n";
  const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-count" };
  const heard = new Heard();
  const s = (open = await stage({
    durable: true,
    ratios: heard,
    files: { ".agents/keeper.md": KEEPER, [`${PLACE}ledger.md`]: LEDGER },
    answers: [reported({ pieces: [{ text: "Fixture: twelve shelves." }] }), reported({ pieces: [{ text: "Fixture: rope and tar." }] })],
  }));
  await s.harness.talk!(THREAD, "keeper", "Fixture: how many shelves?", new WatchedSink());
  const again = await s.restart(true);
  await again.talk!(THREAD, "keeper", "Fixture: and on them?", new WatchedSink());
  heardOnce(heard, s.model.requests);
  await s.close();

  // Answers within the door, read whole, the room so small that the older ones are summarized before the last request; the summary is the call that holds no tools.
  const HALF = LEDGER.slice(0, Math.floor(LEDGER.length / 2));
  const summed = new Heard();
  let reads = 0;
  const t = (open = await stage({
    ratios: summed,
    config: "compaction:\n  reserveTokens: 50000\n  keepRecentTokens: 2000\n",
    files: { ".agents/chief.md": lead(["file_read"]), [`${PLACE}half.md`]: HALF },
    answers: Array(10).fill((req: RecordedRequest) => {
      if (req.tools.length === 0) return { pieces: [{ text: "Fixture summary: the ledger was read." }] };
      reads += 1;
      // Reported at the setting's own ratio, so the count stays where the room is reached.
      return reported(reads <= 4 ? call("file_read", { path: "persistent-workspace/half.md", whole: true }, `r-${reads}`) : REPLY, Math.ceil(promptChars(req.messages).chars / 3.2));
    }),
  }));
  expect((await t.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(t.trace.of("compacted").length).toBeGreaterThan(0);
  // The summary calls report nothing, and are not heard.
  heardOnce(summed, t.model.requests.filter((req) => req.tools.length > 0));
});

test("a part a reading tool gives, with its line, is held to tools.partTokens and to its tool's door, at the calling agent's own ratio: set at the door or past it, a part read on a connection that counts a token a character comes whole, not as the door's line", async () => {
  // A connection whose provider reports a token for each character: some 23,000 characters of ledger are some 23,000 tokens to it.
  const LONG = [LEDGER, LEDGER.replaceAll("Fixture ledger", "Fixture tally")].join("\n\n");
  const once = (req: RecordedRequest, reply: Reply): Reply => ({ ...reply, usage: { input: promptChars(req.messages).chars, output: 5 } });
  for (const partTokens of [6000, 8000]) {
    const s = (open = await stage({
      config: `tools:\n  partTokens: ${partTokens}\n`,
      files: { ".agents/chief.md": lead(["file_read"]), [`${PLACE}long.md`]: LONG },
      answers: [(req) => once(req, call("file_read", { path: "persistent-workspace/note.md" }, "r-0")), (req) => once(req, call("file_read", { path: "persistent-workspace/long.md", how: "part" }, "r-1")), REPLY],
    }));
    expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
    const part = s.model.requests[2]!.messages.find((message) => message.role === "toolResult" && message.toolCallId === "r-1");
    const text = part?.role === "toolResult" ? part.content.flatMap((piece) => (piece.type === "text" ? [piece.text] : [])).join("") : "";
    expect(text).toContain("# Fixture harbor ledger");
    expect(text).toMatch(/\[Lines 1 to \d+ of \d+ shown, about \d+ of \d+ tokens\. file_read reads more/);
    expect(text).not.toContain("file_read answered");
    // The part and its line, a token a character, are no more than the door (6,000 tokens shipped).
    expect(text.length).toBeLessThanOrEqual(6000);
    await s.close();
    open = undefined;
  }
});
