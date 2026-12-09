// The tools a script may not call (4.96: `callers: ["model"]`) are reached by the model as before:
// through `tool_use`, `window`, `workflow` and `ask_author` run as found tools, and `tool_search`,
// `tool_use` and `codemode` are reached by nobody, as before (a carrier carries no carrier, and code
// mode waits on the owner's switch). Called directly, each answers as before (`window.test.ts`,
// `workflow.test.ts`, `search/search.test.ts`, `ask.test.ts`, `tool-use.test.ts`, `codemode.test.ts`).
// Every name and text is invented.
import { afterEach, expect, test } from "bun:test";
import type { SwitchesPort } from "../../src/contract";
import { request, type Stage, stage, textOf } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const ON: SwitchesPort = { state: async () => "on" };
const SEEKER = "---\nname: seeker\ndescription: Fixture seeker.\nmodel: default\ntools: [tool_search, tool_use]\ngiven: [prompt:*]\n---\nFixture seeker: you find the tools you need.\n";

test("through tool_use the model reaches window and workflow, which run as found tools, and reaches neither tool_search, tool_use nor codemode", async () => {
  const s = (open = await stage({
    files: { ".agents/seeker.md": SEEKER },
    switches: ON,
    answers: [
      {
        pieces: [
          { call: "tool_use", args: { name: "window", args: {} }, id: "u-window" },
          { call: "tool_use", args: { name: "workflow", args: { name: "fixture-none" } }, id: "u-workflow" },
          { call: "tool_use", args: { name: "tool_search", args: { words: "ledger" } }, id: "u-search" },
          { call: "tool_use", args: { name: "tool_use", args: { name: "window", args: {} } }, id: "u-use" },
          { call: "tool_use", args: { name: "codemode", args: { code: 'text("never");' } }, id: "u-codemode" },
        ],
      },
      { pieces: [{ text: "<reply>Fixture.</reply>" }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "seeker" }))).outcome.status).toBe("released");
  const started = s.trace.of("tool_started").map((record) => [record.event.callId, record.event.tool, record.event.via ?? null]);
  expect(started).toEqual(expect.arrayContaining([["u-window", "window", "tool_use"], ["u-workflow", "workflow", "tool_use"]]));
  const ended = new Map(s.trace.of("tool_ended").map((record) => [record.event.callId, record.event]));
  // Run as found tools: neither refused nor answered as a tool nobody holds.
  expect(ended.get("u-window")?.refused).toBeUndefined();
  expect(ended.get("u-workflow")?.refused).toBeUndefined();
  // Reached by nobody: each answered in the carrier's words for a tool out of reach.
  expect([ended.get("u-window")?.tool, ended.get("u-workflow")?.tool]).toEqual(["window", "workflow"]);
  for (const id of ["u-search", "u-use", "u-codemode"]) {
    // The carrier ran nothing, and is recorded as itself.
    expect(ended.get(id)?.tool).toBe("tool_use");
    const read = s.model.requests[1]?.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
    expect(read !== undefined && textOf(read) !== "").toBe(true);
  }
}, 30_000);
