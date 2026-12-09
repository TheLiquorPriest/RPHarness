// An answer's pictures kept beside its saved read are written by the harness every time, over
// whatever stands at their names: the door's line never names a file that holds something else, as
// a read made again in the same turn's folder (a resumed turn running a cut-off read again) would
// find a file of the first answer's there. Files live in a map; every text is invented.
import { expect, test } from "bun:test";
import type { AgentRef, FilesPort, Log, RunScope } from "../../src/contract";
import type { RuleRun } from "../../src/files/api";
import { TurnGate } from "../../src/harness/gate";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import type { RunTrace } from "../../src/loop/trace";
import { FakeClock } from "../../src/testing/rig";
import type { HeldTool } from "../../src/tools/registry";

const CHIEF: AgentRef = { id: "chief", definition: "chief" };
const CHART: HeldTool = { name: "chart", family: "fixture", tier: "read", from: "host", reading: true, description: "Fixture chart.", parameters: { type: "object", properties: {} } } as unknown as HeldTool;
const quiet: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
const CALL = { agent: CHIEF, callId: "c-1", tool: "chart", args: {} };
/** A picture of one pixel, as a tool gives it. */
const PIXEL = { type: "image" as const, data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", mimeType: "image/png" };

test("a picture kept beside a saved read is written over whatever stood at its name, and the rescue's line names that file holding this picture", async () => {
  const files = new Map<string, Uint8Array | string>();
  const places = { notes: "notes/", session: "s/", turn: "t1/", writable: [] };
  const port = {
    write: async (_scope: RunScope, path: string, op: { op: string; text?: string; data?: Uint8Array }) => (files.set(path, op.op === "bytes" ? op.data! : op.text!), { status: "written", path }),
    read: async (_scope: RunScope, path: string) => (typeof files.get(path) === "string" ? { status: "read", path, text: files.get(path) } : { status: "missing", path }),
    readBytes: async (_scope: RunScope, path: string) => (files.get(path) instanceof Uint8Array ? { status: "bytes", path, data: files.get(path) } : { status: "missing", path }),
    places: async () => places,
  } as unknown as FilesPort;
  const gate = new TurnGate({
    scope: { user: "fixture-user", chat: "fixture-chat", session: "s", turn: "t1" },
    agent: CHIEF,
    pictureTokens: DEFAULT_SETTINGS.tokens.pictureTokens,
    trace: {} as RunTrace,
    clock: new FakeClock(),
    files: port,
    log: quiet,
    places,
    rules: { toolResult: async () => [] } as unknown as RuleRun,
    words: (name, fields) => `[${name} ${JSON.stringify(fields)}]`,
    tools: new Map([["chart", CHART]]),
    door: { tokens: () => 2000, every: 2000, outlineLines: 30, outlineLineChars: 120 },
    ratio: () => 3.2,
    reaches: () => true,
    takes: async () => true,
    reader: false,
  });
  // A file of an earlier answer stands at the name this answer's picture is kept under.
  const kept = "t1/queries/chief-chief.c-1.chart.picture-1.png";
  files.set(kept, new Uint8Array(Buffer.from("Fixture: an earlier answer's picture.")));
  await gate.after(CALL, { content: [{ type: "text", text: "Fixture chart caption." }, PIXEL] }, new AbortController().signal);
  expect(Buffer.from(files.get(kept) as Uint8Array).toString("base64")).toBe(PIXEL.data);
  const line = await gate.door(CALL, "Fixture chart caption.", { tokens: 3000, pictures: [PIXEL] });
  expect(line?.text).toContain(`"pictures_at":[{"path":"${kept}"}]`);
  expect(Buffer.from(files.get(kept) as Uint8Array).toString("base64")).toBe(PIXEL.data);
});
