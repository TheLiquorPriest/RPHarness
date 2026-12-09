// Code mode (`codemode`, 4.96), in whole turns of the folder host on a scripted model: an agent that
// holds it where the owner has switched it on writes a script, Pi's sandbox runs it, and its agent's
// next request holds what the script printed, in the shipped words; its opening lists the
// declaration of each tool it holds that gives data. Where the switch is not on, nobody holds it.
// Every name and text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { SwitchesPort } from "../../src/contract";
import { CODEMODE_SWITCH } from "../../src/tools/codemode";
import { request, said, type Stage, stage } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [codemode, tide_read, world_query]\ngiven: [prompt:*]\n---\nFixture lead: you run the turn.\n";

/** The host's registry, with code mode where `state` says. */
const switches = (state: "on" | "off" | "waiting"): SwitchesPort => ({ state: async (_user, thing) => (thing.kind === CODEMODE_SWITCH.kind && thing.name === CODEMODE_SWITCH.name && thing.target === CODEMODE_SWITCH.target ? state : "waiting") });

/** The text of a request's messages, the last one first: what the agent was handed after its call. */
const lastResult = (messages: readonly Message[]): string => {
  const last = messages.at(-1);
  return last?.role === "toolResult" ? last.content.map((part) => (part.type === "text" ? part.text : "")).join("") : "";
};

async function staged(state: "on" | "off" | "waiting" | undefined, code: string): Promise<Stage> {
  return (open = await stage({
    files: { ".agents/lead.md": LEAD },
    ...(state !== undefined ? { switches: switches(state) } : {}),
    tools: {
      tide_read: { tier: "read", description: "Fixture: the tide table.", dataSchema: { type: "object", properties: { high: { type: "string" } }, required: ["high"] }, run: async () => ({ ...said("high water at six"), data: { high: "six" } }) },
      world_query: { tier: "read", description: "Fixture: reads the world.", run: async () => said("the boat is late") },
    },
    answers: [{ pieces: [{ call: "codemode", args: { code }, id: "cm-1" }] }, { pieces: [{ text: "<reply>Fixture.</reply>" }] }],
  }));
}

test("a script of an agent that holds code mode where it is switched on runs, and its next request holds what it printed, in the shipped words", async () => {
  const s = await staged("on", 'text("the tide turns at six");');
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const [first, second] = s.model.requests;
  expect(first?.tools.map((tool) => tool.name)).toContain("codemode");
  // Its opening lists the tool that gives data by its declaration, and not the one that gives text.
  const opening = JSON.stringify(first?.messages.filter((message) => (message.role as string) === "system" || message.role === "user"));
  expect(opening).toContain("### `tide_read`");
  expect(opening).toContain("tide_read(args:");
  expect(opening).not.toContain("### `world_query`");
  expect(lastResult(second?.messages ?? [])).toMatch(/^Script completed\nWall time [\d.]+ seconds\nOutput:\nthe tide turns at six$/);
}, 30_000);

test("a script that throws is answered as a failure, in the shipped words", async () => {
  const s = await staged("on", 'throw new Error("no boat");');
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const ended = s.trace.of("tool_ended").find((record) => record.event.callId === "cm-1");
  expect(ended?.event.result.error).toBe(true);
  const answer = lastResult(s.model.requests[1]?.messages ?? []);
  expect(answer).toStartWith("Script failed\n");
  expect(answer).toContain("Script error:\nError: no boat");
  expect(answer).toContain("No tool calls were made.");
}, 30_000);

for (const state of ["off", "waiting", undefined] as const) {
  test(`nobody holds code mode where its switch is ${state ?? "not given by the host"}`, async () => {
    const s = await staged(state, 'text("never");');
    await s.turn(request("t1", { lead: "lead" }));
    const [first, second] = s.model.requests;
    expect(first?.tools.map((tool) => tool.name)).not.toContain("codemode");
    expect(JSON.stringify(first?.messages)).not.toContain("### `tide_read`");
    expect(lastResult(second?.messages ?? [])).not.toContain("never");
  }, 30_000);
}

test("a switch turned off between two turns takes the tool and its index out of the agent's opening, told as switched off", async () => {
  let state: "on" | "off" = "on";
  const s = (open = await stage({
    // The lead is briefed, where a change of its opening is told.
    files: { ".agents/lead.md": LEAD.replace("given: [prompt:*]", "given: [briefing, prompt:*]") },
    switches: { state: async (user, thing) => (thing.kind === CODEMODE_SWITCH.kind ? state : switches("waiting").state(user, thing)) },
    tools: { tide_read: { tier: "read", description: "Fixture: the tide table.", dataSchema: { type: "object", properties: { high: { type: "string" } }, required: ["high"] }, run: async () => said("high water at six") }, world_query: { tier: "read", description: "Fixture: reads the world.", run: async () => said("the boat is late") } },
    answers: [{ pieces: [{ text: "<reply>Fixture one.</reply>" }] }, { pieces: [{ text: "<reply>Fixture two.</reply>" }] }],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  state = "off";
  expect((await s.turn(request("t2", { lead: "lead" }))).outcome.status).toBe("released");
  const [first, second] = s.model.requests;
  expect(first?.tools.map((tool) => tool.name)).toContain("codemode");
  expect(second?.tools.map((tool) => tool.name)).not.toContain("codemode");
  const told = JSON.stringify(second?.messages);
  expect(told).not.toContain("### `tide_read`");
  expect(told).toMatch(/Switched off: [^"]*\.tools\/codemode\.md[^"]*\.prompts\/codemode\.md|Switched off: [^"]*\.prompts\/codemode\.md[^"]*\.tools\/codemode\.md/);
}, 30_000);
