// `into` where the windows refuse a write the gate could not foresee (release 3.2.2's means, section
// 2.4): a window made by another between the gate's read and its make is a name that is taken; one
// gone between its read and its write is gone. Each is said as its cause alone, and the answer
// follows; a window not made, its places not read, failed. The words are the cause's fields as the gate gives them. Every text is invented.
import { expect, test } from "bun:test";
import type { AgentRef, FilesPort, Log, RunScope } from "../../src/contract";
import type { RuleRun } from "../../src/files/api";
import { TurnGate } from "../../src/harness/gate";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import type { RunTrace } from "../../src/loop/trace";
import { FakeClock } from "../../src/testing/rig";
import type { HeldTool } from "../../src/tools/registry";
import type { SharedWindows, WindowAnswer } from "../../src/windows/api";

const SCOPE: RunScope = { user: "fixture-user", chat: "fixture-chat", session: "s1", turn: "t1" };
const CHIEF: AgentRef = { id: "chief", definition: "chief" };
const SURVEY: HeldTool = { name: "survey", family: "fixture", tier: "external", from: "host", reading: true, added: ["into"], description: "Fixture survey.", parameters: { type: "object", properties: {} }, run: async () => ({ content: [] }) };
const VIEW = { name: "notes", life: "turn", lock: null, members: { owner: "chief", writers: [], readers: [] }, parts: [] };
const quiet: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

/** A gate over windows that answer as `answers` says, its words each line's name and fields. */
function gate(answers: { read: WindowAnswer; make?: WindowAnswer; write?: WindowAnswer }, reachesWindow = true): TurnGate {
  const shared = { read: async () => answers.read, make: async () => answers.make, write: async () => answers.write, role: () => "owner" } as unknown as SharedWindows;
  return new TurnGate({
    scope: SCOPE,
    agent: CHIEF,
    pictureTokens: DEFAULT_SETTINGS.tokens.pictureTokens,
    trace: {} as RunTrace,
    clock: new FakeClock(),
    files: {} as FilesPort,
    log: quiet,
    places: { notes: "notes/", session: "sessions/s1/", turn: "sessions/s1/turns/t1/", writable: [] },
    rules: { toolResult: async () => [] } as unknown as RuleRun,
    words: (name, fields) => `${name} ${JSON.stringify(fields)}`,
    tools: new Map([["survey", SURVEY]]),
    ratio: () => 4,
    reaches: (tool) => reachesWindow && tool === "window",
    takes: async (_tool, argument) => argument === "into",
    reader: false,
    shared,
  });
}

async function laid(g: TurnGate): Promise<string[]> {
  const after = await g.after({ agent: CHIEF, callId: "x-1", tool: "survey", args: { into: { name: "notes" } } }, { content: [{ type: "text", text: "Fixture: twelve shelves." }] });
  return after.result.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
}

test("a window made by another between the read and the make: the name is taken, and the answer follows", async () => {
  expect(await laid(gate({ read: { refused: "no_window", window: "notes" }, make: { refused: "exists", window: "notes" } }))).toEqual([`into_not ${JSON.stringify({ tool: "survey", window: "notes", taken: true })}`, "Fixture: twelve shelves."]);
});

test("a window gone between the read and the write: it is gone, and the answer follows", async () => {
  expect(await laid(gate({ read: { ok: VIEW } as unknown as WindowAnswer, write: { refused: "no_window", window: "notes" } }))).toEqual([`into_not ${JSON.stringify({ tool: "survey", window: "notes", gone: true })}`, "Fixture: twelve shelves."]);
});

test("a window that could not be made, its places not read: it failed, and the answer follows", async () => {
  expect(await laid(gate({ read: { refused: "no_window", window: "notes" }, make: { refused: "no_window", window: "notes" } }))).toEqual([`into_not ${JSON.stringify({ tool: "survey", window: "notes", failed: true })}`, "Fixture: twelve shelves."]);
});

test("an agent that cannot reach window does not execute into, and the answer is laid as normal", async () => {
  let touched = false;
  const shared = {
    read: async () => {
      touched = true;
      return { refused: "no_window", window: "notes" };
    },
    make: async () => {
      touched = true;
      return { ok: VIEW };
    },
    write: async () => {
      touched = true;
      return { ok: VIEW };
    },
    role: () => "owner",
  } as unknown as SharedWindows;
  const g = new TurnGate({
    scope: SCOPE,
    agent: CHIEF,
    pictureTokens: DEFAULT_SETTINGS.tokens.pictureTokens,
    trace: {} as RunTrace,
    clock: new FakeClock(),
    files: {} as FilesPort,
    log: quiet,
    places: { notes: "notes/", session: "sessions/s1/", turn: "sessions/s1/turns/t1/", writable: [] },
    rules: { toolResult: async () => [] } as unknown as RuleRun,
    words: (name, fields) => `${name} ${JSON.stringify(fields)}`,
    tools: new Map([["survey", SURVEY]]),
    ratio: () => 4,
    reaches: () => false,
    takes: async (_tool, argument) => argument === "into",
    reader: false,
    shared,
  });
  expect(await laid(g)).toEqual(["Fixture: twelve shelves."]);
  expect(touched).toBe(false);
});
