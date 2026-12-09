// Room in a run (4.86): what the product does when a request would not fit its model's window less the reserve, held
// before and after Pi's compaction takes the job. The run's own older calls are summarized from the compaction part,
// laid out by the carried part, and the request goes on with the run's fixed context as it was, the summary in the
// carried part's words in their place, and the newest calls whole; none of Pi's own words for a compaction reaches the
// model. The count that decides is the one count, Pi's estimate at the connection's ratio, heard on the characters Pi
// counts. The rescue's order before a summary is held in `test/harness/rescue.test.ts`. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import type { ConversationRecord } from "@earendil-works/pi-durable";
import { Seat } from "../../src/durable/seat";
import { Ratios } from "../../src/model/ratio";
import { promptTokens } from "../../src/model/tokens";
import type { Reply } from "../../src/testing/rig";
import { call, REPLY } from "../harness/door-support";
import { CHARACTER, CHAT, PROMPT, type RecordedRequest, request, type Stage, stage, textOf } from "../harness/support";
import { PI_WORDS } from "../harness/wire-record";
import { S1 } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const NOTE = "Fixture note: the harbour wall has a crack below the third bollard, the keeper wants a mason. ".repeat(30);
const noted = (n: number): Reply => call("todo", { items: [{ text: `${NOTE}n${n}`, done: false }] }, `c-${n}`);
const SUMMARY = "Fixture summary: two lines on the harbour wall were noted.";
const COMPACTION_WORDS = "Write what the lead must still have after the detail is gone";
/** The carried part's heading of a summary of a run's own work, as the request after it lays it. */
const RUN_SUMMARY_HEADING = "# Your earlier work in this run, in short";
/** Every text a request carried, joined. */
const all = (req: RecordedRequest): string => req.messages.map((message) => textOf(message)).join("\n");

/**
 * The default lead notes three long lines on its list, then replies; its fourth request (some 13,000 tokens at the
 * setting's ratio, its third some 12,100) is past its model's window (64,000) less a reserve that leaves it 12,600.
 * The summary call is the call that holds no tools.
 */
async function noting(durable: boolean): Promise<Stage> {
  return (open = await stage({
    durable,
    config: "compaction:\n  reserveTokens: 51400\n  keepRecentTokens: 1000\n",
    answers: [noted(1), noted(2), noted(3), (req: RecordedRequest) => (req.tools.length === 0 ? { pieces: [{ text: SUMMARY }] } : REPLY), REPLY],
  }));
}

test("a run's own older calls past the room: summarized from the compaction part, the request going on with its fixed context, the summary in the carried part's words and its newest call whole, and none of Pi's words anywhere", async () => {
  const s = await noting(false);
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(s.model.requests).toHaveLength(5);
  const [, , , summary, after] = s.model.requests;

  // The summary call: the compaction part's words, the run's older calls as the carried part lays them, and no tools.
  expect(summary!.tools).toEqual([]);
  expect(all(summary!)).toContain(COMPACTION_WORDS);
  expect(all(summary!)).toContain(`${NOTE}n1`);
  expect(all(summary!)).not.toContain(`${NOTE}n3`);

  // The request after it: the fixed context as it was (the prompt among it), the summary in the carried part's words, the newest calls whole after it, the oldest gone.
  expect(all(after!)).toContain(String(PROMPT.at(-1)!.content));
  expect(all(after!)).toContain(RUN_SUMMARY_HEADING);
  expect(all(after!)).toContain(SUMMARY);
  // A call's arguments are in no text of a message, so the messages are read as their JSON.
  const whole = JSON.stringify(after!.messages);
  expect(whole).not.toContain(`${NOTE}n1`);
  expect(whole.indexOf(SUMMARY)).toBeLessThan(whole.indexOf(`${NOTE}n2`));
  expect(whole.indexOf(`${NOTE}n2`)).toBeLessThan(whole.indexOf(`${NOTE}n3`));

  for (const req of s.model.requests) for (const words of PI_WORDS) expect(all(req)).not.toContain(words);
  expect(s.trace.of("compacted").map((record) => [record.event.reason, record.event.of])).toEqual([["would-not-fit", "run"]]);
  expect((await s.harness.sessions!.compactions(S1)).map((one) => [one.of, one.summary, one.reason])).toEqual([["run", SUMMARY, "would-not-fit"]]);
});

test.failing("a run's own older calls past the room, on a seat: Pi's record of the session holds one compaction entry, of the run, with the summary, and nothing of Pi's framing (fails today: Pi's compaction is switched off on the seat and the harness makes room by a point of its own; turned plain by 4.86's commit 7, the switch)", async () => {
  const s = await noting(true);
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const file = join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1", "rph.sqlite");
  await s.harness.close();
  const seat = await Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const conversations: readonly ConversationRecord[] = await seat.harness.commit(async (tx) => (await tx.scanConversations({}, 100)).items, BACKGROUND_CONTEXT);
    const compactions = [];
    for (const record of conversations) {
      const entries = await (await seat.harness.conversation(record.id, BACKGROUND_CONTEXT))!.entries({ order: "ascending" }, 500, undefined, BACKGROUND_CONTEXT);
      compactions.push(...entries.items.filter((entry) => entry.kind === "pi.compaction"));
    }
    expect(compactions).toHaveLength(1);
    expect(compactions[0]!.data).toMatchObject({ reason: "threshold", of: "run", summary: SUMMARY });
    const laid = JSON.stringify(compactions[0]!.model);
    expect(laid).toContain(SUMMARY);
    for (const words of PI_WORDS) expect(laid).not.toContain(words);
  } finally {
    await seat.close();
  }
});

/** Every call the ratios heard, as heard. */
class Heard extends Ratios {
  readonly calls: { chars: number; tokens: number }[] = [];
  override heard(user: string, connection: string, chars: number, tokens: number, keep: number): void {
    this.calls.push({ chars, tokens });
    super.heard(user, connection, chars, tokens, keep);
  }
}

/** A request's characters as pi-ai's estimate counts them: a message's text and thinking, a call's name and its arguments as JSON, a system message's text and sections joined, and its tools as JSON. */
function piChars(messages: readonly Message[]): number {
  let chars = 0;
  for (const message of messages) {
    if (message.role === "system") {
      const text = typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
      const sections = Object.values(message.sections ?? {}).filter((one): one is string => one !== null);
      chars += [text, ...sections].filter((part) => part.length > 0).join("\n\n").length;
      for (const tools of [message.toolsAdded, message.toolsRemoved]) if (tools !== undefined && tools.length > 0) chars += JSON.stringify(tools).length;
    } else if (message.role === "user" || message.role === "toolResult") {
      chars += typeof message.content === "string" ? message.content.length : message.content.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : 0), 0);
    } else {
      for (const part of message.content) chars += part.type === "text" ? part.text.length : part.type === "thinking" ? part.thinking.length : part.name.length + JSON.stringify(part.arguments).length;
    }
  }
  return chars;
}

test.failing("the ratio is heard on the characters Pi's estimate counts, tools as their JSON among them, so that Pi's count at it comes out at the provider's (fails today: it is heard on the harness's own count, which lays tools another way; turned plain by 4.86's commit 3, the one count)", async () => {
  const heard = new Heard();
  const s = (open = await stage({ ratios: heard, answers: [{ ...noted(1), usage: { input: 4_000, output: 10 } }, { ...REPLY, usage: { input: 4_500, output: 10 } }] }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(heard.calls.map((one) => one.chars)).toEqual(s.model.requests.map((req) => piChars(req.messages)));
  // The tools are what tell the two counts apart: a lead's list counts more as JSON.
  expect(piChars(s.model.requests[0]!.messages)).toBeGreaterThan(promptTokens(s.model.requests[0]!.messages, 1));
});
