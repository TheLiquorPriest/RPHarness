// What an agent is told of sizes when it starts others (series 1.2's plan, its sections 6.3 and 7.3):
// a preview measures the names of the caller's own window as a start hands them over, so the two
// agree; a piece's line says what it sent once, the tokens its provider's cache answered among
// them, not twice; and an agent is started against its first request as its runner counts it, a
// writer's prompt and prefilled start among it. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import { promptTokens } from "../../src/model/tokens";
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

/** The window of the stage's model, which a start is checked against less `compaction.reserveTokens`. */
const WINDOW = 64_000;

/** What the lead was answered for the call `id`, whole: where its own room cut what it read of the answer, as the turn keeps it. */
async function toldWhole(s: Stage, id: string): Promise<string> {
  const [kept] = await Array.fromAsync(new Bun.Glob(`**/cache/results/${id}.md`).scan({ cwd: s.dir, absolute: true }));
  return kept !== undefined ? await Bun.file(kept).text() : answerTo(s.model.requests.at(-1)!, id);
}

test("a helper is started against its first request as its runner counts it: one token past its room and it is not started, at its room it is", async () => {
  const BRIEF = `Fixture: read the tide table. ${"The bar shifts with each spring tide. ".repeat(40)}`;
  const HELPER = "---\nname: scout\ndescription: Fixture scout.\nmodel: default\ntools: [tide_table]\n---\nFixture scout: you read what you are given.\n";
  const play = async (reserve: number) => {
    const s = (open = await stage({
      files: { ".agents/chief.md": CHIEF, ".agents/scout.md": HELPER },
      tools: TOOLS,
      config: `compaction:\n  reserveTokens: ${reserve}\n`,
      answers: [call("delegate", "d-1", { agent: "scout", brief: BRIEF }), { pieces: [{ text: "Read." }] }, reply, reply],
    }));
    await s.turn(request("t1", { lead: "chief" }));
    const helper = s.model.requests.find((sent) => sent.messages.some((message) => message.role === "user" && textOf(message).includes("The bar shifts")) && sent.tools.every((tool) => tool.name !== "delegate"));
    const told = await toldWhole(s, "d-1");
    await s.close();
    open = undefined;
    return { helper, told };
  };
  const first = (await play(0)).helper;
  expect(first).toBeDefined();
  const size = promptTokens(first!.messages as Message[], 3.2, 1372);
  const past = await play(WINDOW - size + 1);
  expect(past.helper).toBeUndefined();
  expect(past.told).toContain(String(size));
  const at = await play(WINDOW - size);
  expect(at.helper).toBeDefined();
});

test("a writer is started against its first request, its prompt and its prefilled start among it: past its room it is not started, and the lead is told its size", async () => {
  const LONG = "Fixture chat line: the keeper climbs the stair and trims the lamp. ".repeat(2000);
  const s = (open = await stage({
    drafted: true,
    config: "compaction:\n  reserveTokens: 40000\n",
    answers: [{ pieces: [{ text: "<intent>Hand the prose over.</intent>" }, { call: "write_reply", args: { brief: "Keep to her words." } as never, id: "w-1" }] }, { pieces: [{ text: " has not come." }] }, { pieces: [{ text: "<reply>Done.</reply>" }] }, { pieces: [{ text: "<reply>Done.</reply>" }] }],
  }));
  const prompt = [{ role: "user" as const, content: LONG }, ...PROMPT, { role: "assistant" as const, content: "The boat" }];
  await s.turn(request("t1", { prefill: "The boat", prompt }));
  // No request went out on the writer's prefilled start: it was not started.
  expect(s.model.requests.some((sent) => sent.messages.at(-1)?.role === "assistant")).toBe(false);
  expect(await toldWhole(s, "w-1")).toContain(String(WINDOW - 40_000));
});
