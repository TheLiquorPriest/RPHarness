// What an agent is told of sizes when it starts others (series 1.2's plan, its sections 6.3 and 7.3):
// a preview measures the names of the caller's own window as a start hands them over, so the two
// agree; and a piece's line says what it sent once, the tokens its provider's cache answered among
// them, not twice. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import { type HostToolFixture, PROMPT, request, said, type Stage, stage, textOf, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const TIDES = `Fixture tide table: ${"high water at six, low water at noon; ".repeat(12)}`.trim();
const WORLD = "Fixture world: the storm is an hour off, and the boat is two days late.";
const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [tide_table, delegate, task, window]\ngiven: [prompt:*, briefing]\n---\nFixture chief: you run the turn.\n";
const SCOUT = "---\nname: scout\ndescription: Fixture scout.\nmodel: default\ntools: []\ngiven: [briefing:world]\n---\nFixture scout: you read what you are given.\n";
const TOOLS: Record<string, HostToolFixture> = { tide_table: { tier: "read", description: "Fixture: gives the tide table.", run: async () => said(TIDES) } };

const call = (name: string, id: string, args: Record<string, unknown> = {}) => ({ pieces: [{ call: name, args: args as never, id }] });
const reply = { pieces: [{ text: "<reply>No boat tonight.</reply>" }] };

function answerTo(sent: { messages: readonly Message[] }, id: string): string {
  const found = sent.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
  return found === undefined ? "" : textOf(found);
}

test("a preview measures a name of the caller's own window, and a section of its briefing its definition names, as the start that follows hands them over", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/scout.md": SCOUT },
    tools: TOOLS,
    answers: [
      call("tide_table", "c1"),
      call("delegate", "p-1", { agent: "scout", brief: "Fixture: read the tides.", attach: ["call:c1"], preview: true }),
      call("delegate", "d-1", { agent: "scout", brief: "Fixture: read the tides.", attach: ["call:c1"] }),
      { pieces: [{ text: "High water at six." }] },
      reply,
    ],
  }));

  const outcome = await s.harness.answer(request("t1", { lead: "chief", prompt: PROMPT, briefing: [{ name: "world", text: WORLD }] }), new WatchedSink(s.clock), new AbortController().signal);

  expect(outcome.status).toBe("released");
  const [, , leadThird, scout] = s.model.requests;
  // The preview found both, each with a size, and said of neither that it could not be found.
  const preview = answerTo(leadThird!, "p-1");
  expect(preview).toMatch(/briefing:world: \d+ tokens, named by its definition/);
  expect(preview).toMatch(/call:c1: \d+ tokens, added by you/);
  expect(preview).not.toContain("could not be found");
  // And the start handed over what the preview measured.
  const given = textOf(scout!.messages[1]!);
  expect(given).toContain(TIDES);
  expect(given).toContain(WORLD);
});

test("a piece's line says what it sent once: what its provider's cache answered is among it, not added to it", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/scout.md": SCOUT },
    tools: TOOLS,
    answers: [
      // A brief about as long as what the provider says the piece's request came to, at three to four characters a token: the connection's ratio is taken from that report.
      call("task", "t-1", { agent: "scout", pieces: [{ brief: `Fixture: read the tides.${" The tide table is long, so read it line by line.".repeat(62)}` }] }),
      // As a provider counts it: 100 tokens it had not seen, 900 its cache answered, 50 it kept.
      { pieces: [{ text: "High water at six." }], usage: { input: 100, cacheRead: 900, cacheWrite: 50, output: 7 } },
      reply,
    ],
  }));

  const outcome = await s.harness.answer(request("t1", { lead: "chief", prompt: PROMPT, briefing: [{ name: "world", text: WORLD }] }), new WatchedSink(s.clock), new AbortController().signal);

  expect(outcome.status).toBe("released");
  expect(answerTo(s.model.requests.at(-1)!, "t-1")).toContain("made 1 model calls, sent 1050 tokens and wrote 7.");
});
