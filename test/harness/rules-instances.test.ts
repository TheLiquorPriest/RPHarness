// Whom a rule of a moment speaks to (§5.4; series 1.2's plan, its section 7.3): an agent started by
// one of its own definition, a fork or an instance it handed a piece of its work, is its caller's
// work, so a rule addressed to that definition fires for the caller at the caller's moments and never
// for the piece: a piece is not told that the reply is owed, makes no further call for it, and its
// answer is the one it gave. A rule that watches what a tool answers holds for the piece as for any
// agent. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { RuleFiring } from "../../src/contract";
import { type HostToolFixture, request, said, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [task, tide_table]\ngiven: [prompt:*]\n---\nFixture chief: you run the turn.\n";
/** A reminder at a run's end for the lead's definition, on a fact every agent of the turn reads the same. */
const OWED = "---\ndescription: Fixture - a run that owes the player a reply and is ending with none.\nagents: [chief]\nfact: reply.owed > 0\nat: run-end\nrepeat: always\n---\nFixture reminder: the player is still owed a reply.\n";
/** A rule that watches a tool's answer, for the lead's definition. */
const WATCH = "---\ndescription: Fixture - a tide table read.\nagents: [chief]\nscope: [result:tide_table]\ncondition: 'High water'\n---\nFixture note: check the table against the almanac.\n";
const TOOLS: Record<string, HostToolFixture> = { tide_table: { tier: "read", description: "Fixture: gives the tide table.", run: async () => said("High water at six.") } };

function firings(s: Stage): RuleFiring[] {
  return s.told.filter((told) => told.kind === "ruleFired").map((told) => told.payload as RuleFiring);
}
const whole = (sent: { messages: readonly Message[] }): string => sent.messages.map((message) => textOf(message)).join("\n");
/** The brief a piece was started with is the last message it holds from its caller. */
const south = (sent: { messages: readonly Message[] }): boolean => whole(sent).includes("the south shore");

test("a run-end rule addressed to the lead's definition does not fire for a fork of the lead or for an instance of its definition: each piece's answer is the one it gave, the lead is reminded at its own run's end, and a rule that watches a tool's answer holds for a piece", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".rules/reply-missing.md": OWED, ".rules/almanac.md": WATCH },
    tools: TOOLS,
    answers: [
      { pieces: [{ call: "task", args: { pieces: [{ brief: "Fixture piece: the north shore.", fork: true }, { brief: "Fixture piece: the south shore." }] }, id: "t-1" }] },
      // The instance reads the tide table, then answers; the fork answers at once. Each ends on its answer.
      (sent) => (south(sent) && !whole(sent).includes("High water") ? { pieces: [{ call: "tide_table", args: {}, id: "c-1" }] } : { pieces: [{ text: south(sent) ? "South: a boat ashore." : "North: nothing ashore." }] }),
      (sent) => (south(sent) && !whole(sent).includes("High water") ? { pieces: [{ call: "tide_table", args: {}, id: "c-1" }] } : { pieces: [{ text: south(sent) ? "South: a boat ashore." : "North: nothing ashore." }] }),
      (sent) => ({ pieces: [{ text: south(sent) ? "South: a boat ashore." : "North: nothing ashore." }] }),
      // The lead, its pieces answered, would end with no reply: the rule fires for it.
      { pieces: [{ text: "Both shores are read." }] },
      { pieces: [{ text: "<reply>A boat lies on the south shore.</reply>" }] },
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", reply: "A boat lies on the south shore." });
  // Six calls and no more: neither piece was given a further call by the reminder.
  expect(s.model.requests).toHaveLength(6);
  const fired = firings(s);
  // The reminder fired once, for the lead, which no agent started.
  expect(fired.filter((firing) => firing.rule === "reply-missing").map((firing) => firing.agent.parent)).toEqual([undefined]);
  // The rule that watches the tool's answer fired for the piece that read the table.
  expect(fired.filter((firing) => firing.rule === "almanac").map((firing) => firing.agent.parent !== undefined)).toEqual([true]);
  // The lead read each piece's own answer.
  const answered = s.model.requests[4]!.messages.find((message) => message.role === "toolResult" && message.toolCallId === "t-1");
  expect(textOf(answered!)).toContain("North: nothing ashore.");
  expect(textOf(answered!)).toContain("South: a boat ashore.");
  expect(textOf(answered!)).not.toContain("Fixture reminder");
});
