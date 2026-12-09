// A cut answer is never called a whole (release 3.2.2's means, section 2.3): an answer cut to fit
// whose whole could not be kept says so where it is carried (`notKept`), and the rescue lays no line
// for it, whether the gate that cut it or a later one, by what the session keeps of it, is asked.
// Files live in a map; every text is invented.
import { expect, test } from "bun:test";
import type { AgentRef, FilesPort, Log, RunScope } from "../../src/contract";
import type { RuleRun } from "../../src/files/api";
import { TurnGate } from "../../src/harness/gate";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import type { RunTrace } from "../../src/loop/trace";
import type { RecordedAnswer } from "../../src/sessions/file";
import { FakeClock } from "../../src/testing/rig";
import type { HeldTool } from "../../src/tools/registry";

const CHIEF: AgentRef = { id: "chief", definition: "chief" };
const SEARCH: HeldTool = { name: "fixture_search", family: "fixture", tier: "external", from: "host", reading: true, added: ["whole"], description: "Fixture search.", parameters: { type: "object", properties: { whole: { type: "boolean" } } }, run: async () => ({ content: [] }) };
const quiet: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
const WHOLE = Array.from({ length: 4000 }, (_, i) => `Fixture hit ${i}: a crate of rope and tar on the north quay.`).join("\n");
const CALL = { agent: CHIEF, callId: "c-1", tool: "fixture_search", args: { query: "rope", whole: true } };

/** A gate in turn `turn`; where `refusing`, over files where nothing under `cache/results/` can be written. */
function gateIn(turn: string, files: Map<string, string>, refusing: boolean, recorded?: (callId: string) => Promise<RecordedAnswer | undefined>): TurnGate {
  const places = { notes: "notes/", session: "s/", turn: `${turn}/`, writable: [] };
  const port = {
    write: async (_scope: RunScope, path: string, op: { text: string }) => (refusing && path.includes("cache/results/") ? { status: "refused", path, reason: "mounted", writable: [] } : (files.set(path, op.text), { status: "written", path })),
    read: async (_scope: RunScope, path: string) => (files.has(path) ? { status: "read", path, text: files.get(path)! } : { status: "missing", path }),
    places: async () => places,
  } as unknown as FilesPort;
  return new TurnGate({
    scope: { user: "fixture-user", chat: "fixture-chat", session: "s", turn },
    agent: CHIEF,
    pictureTokens: DEFAULT_SETTINGS.tokens.pictureTokens,
    trace: {} as RunTrace,
    clock: new FakeClock(),
    files: port,
    log: quiet,
    places,
    rules: { toolResult: async () => [] } as unknown as RuleRun,
    words: (name, fields) => `[${name} ${JSON.stringify(fields)}]`,
    tools: new Map([["fixture_search", SEARCH]]),
    door: { tokens: () => 6000, every: 6000, outlineLines: 30, outlineLineChars: 120 },
    ratio: () => 3.2,
    reaches: () => true,
    takes: async () => true,
    reader: false,
    ...(recorded !== undefined ? { recorded } : {}),
  });
}

test("an answer cut to fit whose whole could not be kept says so, and no rescue lays a line for it: neither its own gate nor a later one by what its session keeps", async () => {
  const files = new Map<string, string>();
  const cutter = gateIn("t1", files, true);
  const after = await cutter.after(CALL, { content: [{ type: "text", text: WHOLE }] }, new AbortController().signal, [], 20_000);
  expect(after.result.notKept).toBe(true);
  expect(after.result.kept).toBeUndefined();
  const laid = (after.read ?? after.result.content).map((part) => (part.type === "text" ? part.text : "")).join("\n");
  expect(laid.length).toBeLessThan(WHOLE.length);

  // Its size past every door: what keeps a line from it is that its whole was kept nowhere.
  const past = { tokens: 1_000_000, pictures: [] };
  expect(await cutter.door(CALL, laid, past)).toBeUndefined();
  // A later turn's gate, where a whole could be kept: it keeps nothing of the cut as though it were the whole.
  expect(await gateIn("t2", files, false, async () => ({ notKept: true })).door(CALL, laid, past)).toBeUndefined();
  expect([...files.keys()].filter((path) => path.includes(".rescued"))).toEqual([]);
});

test("a tool's own answer that says its whole was kept nowhere is taken without it: only RPH says that of an answer", async () => {
  const gate = gateIn("t1", new Map(), false);
  const own = { content: [{ type: "text" as const, text: "Fixture hit 1: a coil of rope." }], notKept: true as const };
  const after = await gate.after(CALL, own, new AbortController().signal);
  expect(after.result.notKept).toBeUndefined();
  expect((await gate.bound(CALL, own)).result.notKept).toBeUndefined();
});
