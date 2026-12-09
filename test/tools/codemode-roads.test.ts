// What a script's calls answered reaches no model by any road (4.96): not the agent's next request,
// a fork of the agent, a piece it hands a name of its window to, the earlier turns a session carries
// or their summing-up, a rescue of a request too long, nor a turn gone on with from its kept work;
// only what the script printed does. Every name and text is invented.
import { afterEach, expect, test } from "bun:test";
import type { SwitchesPort } from "../../src/contract";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { promptTokens } from "../../src/model/tokens";
import type { Answer, Reply } from "../../src/testing/rig";
import { TOO_LONG } from "../harness/door-support";
import { type RecordedRequest, request, said, type Stage, stage, textOf } from "../harness/support";
import { play, played, S1, turn } from "../sessions/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const ON: SwitchesPort = { state: async () => "on" };
/** What the tool a script calls answers: no model may read it. */
const HIDDEN = "Fixture: the keeper's ledger says forty barrels.";
/** What the script prints of it: what the model reads. */
const PRINTED = "Fixture: the ledger was read.";
const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [codemode, ledger_read, task, window]\ngiven: [prompt:*, session:carry, briefing]\n---\nFixture lead: you run the turn.\n";
const TOOLS = { ledger_read: { tier: "read" as const, description: "Fixture: reads the ledger.", run: async () => said(HIDDEN) } };
const SCRIPT: Reply = { pieces: [{ call: "codemode", args: { code: `await tools.ledger_read({});\ntext(${JSON.stringify(PRINTED)});` }, id: "cm-1" }] };
const REPLY: Reply = { pieces: [{ text: "<reply>Fixture.</reply>" }] };

/** Every request any agent of the stage sent, whole, as text. */
const everything = (s: Stage): string => s.model.requests.map((req) => req.messages.map((message) => textOf(message)).join("\n")).join("\n");

test("a fork of the agent, a piece handed the script's call by name, the earlier turns a session carries and their summing-up read nothing the script's calls answered", async () => {
  const s = (open = await stage({
    config: "compaction:\n  keepTurns: 2\n",
    files: { ".agents/lead.md": LEAD },
    switches: ON,
    tools: TOOLS,
    answers: [
      SCRIPT,
      { pieces: [{ call: "task", args: { pieces: [{ brief: "Fixture: go on from here.", fork: true, name: "onward" }] }, id: "t-1" }] },
      { pieces: [{ text: "Fixture: went on." }] },
      { pieces: [{ call: "task", args: { pieces: [{ brief: "Fixture: look at what the script read.", attach: ["call:cm-1/c1", "call:cm-1"] }] }, id: "t-2" }] },
      { pieces: [{ text: "Fixture: looked." }] },
      played(1),
      played(2),
      played(3),
      { pieces: [{ text: "Fixture summary." }] },
      played(4),
    ],
  }));
  await play(s, ["t1", "t2", "t3"]);
  // Summed up at the start of the next turn.
  await s.harness.sessions!.compact(S1);
  expect((await s.turn(turn("t4", { parent: "t3" }))).outcome.status).toBe("released");
  // Every request was made: the fork's, the piece's and the summing-up's among them.
  expect(s.model.requests).toHaveLength(10);
  const all = everything(s);
  expect(all).toContain(PRINTED);
  expect(all).not.toContain(HIDDEN);
  // The piece was handed the codemode call, which holds what was printed; the script's call is no name of the window, and its caller is told so.
  const piece = s.model.requests.find((req) => req.messages.some((message) => textOf(message).includes("Fixture: look at what the script read.")));
  expect(piece?.messages.map((message) => textOf(message)).join("\n")).toContain(PRINTED);
  expect(textOf(s.trace.of("tool_ended").find((record) => record.event.callId === "t-2")!.event.result)).toContain("was not given call:cm-1/c1: it could not be found.");
  // The summing-up read the conversation, the script's answer in it.
  expect(s.trace.of("compacted").length).toBeGreaterThan(0);
  expect(s.model.requests[8]?.messages.map((message) => textOf(message)).join("\n")).toContain(PRINTED);
}, 30_000);

test("a rescue of a request too long turns the script's answer into its line, and reads nothing the script's calls answered", async () => {
  const ROOM = 64_000 - 16_384;
  /** A refusal of a request that fits once `spared` tokens of it go. */
  const refusedAt = (spared: number): Answer => (req: RecordedRequest) => {
    const tokens = promptTokens(req.messages, 3.2, DEFAULT_SETTINGS.tokens.pictureTokens);
    return TOO_LONG(Math.ceil((ROOM * tokens) / (tokens - spared)));
  };
  const LONG = `await tools.ledger_read({});\ntext(${JSON.stringify(PRINTED)});\ntext("tide ".repeat(2500));`;
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD },
    switches: ON,
    tools: TOOLS,
    answers: [{ pieces: [{ call: "codemode", args: { code: LONG }, id: "cm-1" }] }, refusedAt(3_000), REPLY],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const resent = s.model.requests[2]?.messages.find((message) => message.role === "toolResult" && message.toolCallId === "cm-1");
  expect(resent === undefined ? "" : textOf(resent)).toStartWith("[codemode answered ");
  expect(everything(s)).not.toContain(HIDDEN);
}, 30_000);

test("a turn gone on with after its model refused, its work rebuilt from the seat or from the session file, reads nothing the script's calls answered, and its points name the script's call alone", async () => {
  const REFUSED: Answer = { pieces: [{ thinking: "Fixture thought." }], end: { error: "This request was blocked as it seems to violate the provider's Terms of Service. Fixture words.", stop: "refusal" } };
  const s = (open = await stage({
    drafted: true,
    config: "calls:\n  retryWaitSeconds: 0\n  refusalRetries: 0\n",
    files: { ".agents/lead.md": LEAD },
    switches: ON,
    tools: TOOLS,
    answers: [SCRIPT, REFUSED, REPLY],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("failed");
  expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ points: [{ call: 1, tools: ["codemode"] }] });
  expect((await s.turn(request("t1", { lead: "lead", resume: {} }))).outcome.status).toBe("released");
  const again = s.model.requests[2]?.messages ?? [];
  expect(again.some((message) => message.role === "toolResult" && textOf(message).includes(PRINTED))).toBe(true);
  expect(everything(s)).not.toContain(HIDDEN);
}, 30_000);
