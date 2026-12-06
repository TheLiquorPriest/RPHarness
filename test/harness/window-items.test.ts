// What a standing session's window holds across its stretches, on the folder host: a thing let go in
// one stretch is listed in a later one with its true size, and `bring_back` there brings it whole.
// Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { type RecordedRequest, request, type Stage, stage, textOf, WatchedSink } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const PLACE = "chats/wren-hale/lighthouse/persistent-workspace/";
const LEAD = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";

/** A stage whose chief says each turn's words to the warden and waits, the warden working as `warden` scripts it. */
async function wardenStage(warden: string, files: Record<string, string>, answers: Parameters<typeof stage>[0]["answers"]) {
  const s = (open = await stage({ files: { ".agents/chief.md": LEAD, ".agents/warden.md": warden, ...files }, answers }));
  const play = async (turn: string, parent: string | null) => {
    const req = request(turn, { lead: "chief", ...(parent !== null ? { parent } : {}) });
    await s.host.givePrompt(req.scope, { messages: req.prompt }, parent);
    expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
  };
  return { s, play };
}

/** How many times `words` stand in a request's messages. */
function times(request: RecordedRequest, words: string): number {
  return request.messages.map((message) => textOf(message)).join("\n").split(words).length - 1;
}

/** The text of the result of the call `id` in a request. */
function resultText(request: RecordedRequest, id: string): string | undefined {
  const found = request.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
  return found === undefined ? undefined : textOf(found);
}

test("a call's result let go in one stretch is listed in the next with its true size, and brought back there whole", async () => {
  const LEDGER = `Fixture ledger: ${"the east door is kept by night and by day. ".repeat(40)}`;
  const WARDEN = "---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [window, file_read]\n---\nFixture warden: keep the door.\n";
  const { s, play } = await wardenStage(WARDEN, { [`${PLACE}ledger.md`]: `${LEDGER}\n` }, [
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 1.", wait: true }, id: "s-1" }] },
    { pieces: [{ call: "file_read", args: { path: "persistent-workspace/ledger.md" }, id: "r-1" }] },
    { pieces: [{ call: "window", args: { let_go: [{ name: "call:r-1" }] }, id: "w-1" }] },
    { pieces: [{ text: "Fixture warden 1." }] },
    { pieces: [{ text: "<reply>Fixture reply 1.</reply>" }] },
    { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words 2.", wait: true }, id: "s-2" }] },
    { pieces: [{ call: "window", args: {}, id: "w-2" }] },
    { pieces: [{ call: "window", args: { bring_back: ["call:r-1"] }, id: "w-3" }] },
    { pieces: [{ text: "Fixture warden 2." }] },
    { pieces: [{ text: "<reply>Fixture reply 2.</reply>" }] },
  ]);
  await play("t1", null);
  // Let go in the first stretch: its line in its place.
  expect(times(s.model.requests[3]!, LEDGER.trim())).toBe(0);
  const size = Number(/call:r-1, (\d+) tokens/.exec(resultText(s.model.requests[3]!, "r-1") ?? "")?.[1]);
  expect(size).toBeGreaterThan(300);

  await play("t2", "t1");
  // The second stretch goes on from its line as it stood: nothing of the first stretch's work moves.
  expect(resultText(s.model.requests[6]!, "r-1")).toBe(resultText(s.model.requests[3]!, "r-1"));
  // Its list names it let go, at its size.
  const listed = resultText(s.model.requests[7]!, "w-2") ?? "";
  expect(listed).toContain(`call:r-1: the result of file_read, ${size} tokens`);
  // Brought back, it is whole again.
  const back = s.model.requests[8]!;
  expect(resultText(back, "r-1")).toContain(LEDGER.trim());
  expect(times(back, LEDGER.trim())).toBe(1);
});
