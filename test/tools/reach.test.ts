// An agent's own file places (build 3's item 10, RPH's part): the folder host gives each agent of a
// chat a folder of its own (`Places.own`, `workspace/agents/<definition>/`), listed among the places
// it may write; and where a host names the only folders of the chat's level an agent reaches
// (`Places.reads`), its file tools reach nothing else there: no read, listing, glob or search finds a
// sibling's folder, while it reads and writes its own. Without `reads`, an agent reaches the chat's
// level as before. Everything here is invented.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { AgentRef, FilesPort, JsonObject, ToolCtx } from "../../src/contract";
import { fileFind, fileRead, fileWrite } from "../../src/tools";
import type { OwnTool, Words } from "../../src/tools/kit";
import { type Bench, bench, SCOPE, SIZES, textOf } from "./base/support";

const MARA: AgentRef = { id: "mara-1", definition: "mara" };
const OTHER: AgentRef = { id: "tomas-1", definition: "tomas" };
const SECRET = "Fixture: Tomas hid the key under the third stair.";

let b: Bench;
let words: Words;

beforeAll(async () => {
  b = await bench();
  const lines = await b.guidance.part("tool-notices");
  words = (name, fields) => (lines?.format === "lines" ? lines.line(name, fields) : undefined);
});
afterAll(() => b.close());

/** The three file tools over `files`, as `agent` calls them. */
function tools(files: FilesPort, agent: AgentRef) {
  const deps = { files, words, texts: new Map(), sizes: () => SIZES };
  const ctx: ToolCtx = { scope: SCOPE, agent, run: "kit-run", callId: "call-1", signal: new AbortController().signal, onUpdate: () => {} };
  const call = (tool: OwnTool) => (args: JsonObject) => tool.run(args, ctx).then(textOf);
  return { read: call(fileRead(deps)), find: call(fileFind(deps)), write: call(fileWrite(deps)) };
}

test("the folder host gives each agent of a chat a folder of its own, among the places it may write, and none to a scope with no agent", async () => {
  const places = await b.host.files.places(SCOPE, MARA);
  expect(places.own).toBe("workspace/agents/mara/");
  expect(places.writable).toContain("workspace/agents/mara/");
  expect((await b.host.files.places(SCOPE)).own).toBeUndefined();
  expect(await b.host.files.write(SCOPE, "workspace/agents/mara/x.md", { op: "write", text: "x\n" }, OTHER)).toMatchObject({ status: "refused" });
});

test("an agent given reads reaches no sibling folder of the chat's level by any file tool, and reads and writes its own", async () => {
  const other = (await b.host.files.places(SCOPE, OTHER)).own!;
  expect(await tools(b.host.files, OTHER).write({ path: `${other}key.md`, op: "write", text: `${SECRET}\n` })).not.toContain("outside");
  // Without reads, an agent reaches the chat's level as before.
  expect(await tools(b.host.files, MARA).read({ path: `${other}key.md` })).toContain(SECRET);

  // A host that names the only folders of the chat's level Mara's agent reaches: her own.
  const narrowed: FilesPort = { ...b.host.files, places: async (scope, agent) => {
    const places = await b.host.files.places(scope, agent);
    return agent?.definition === "mara" && places.own !== undefined ? { ...places, reads: [places.own] } : places;
  } };
  const mara = tools(narrowed, MARA);
  const own = (await narrowed.places(SCOPE, MARA)).own!;

  for (const answer of [
    await mara.read({ path: `${other}key.md` }),
    await mara.read({ path: `./${own}../tomas/key.md` }),
    await mara.find({ by: "list", path: other }),
    await mara.find({ by: "grep", pattern: "third stair", literal: true, path: other }),
  ]) {
    expect(answer).not.toContain(SECRET);
    expect(answer).toContain("outside");
  }
  for (const answer of [
    await mara.find({ by: "list", depth: 5 }),
    await mara.find({ by: "glob", pattern: "**/*.md" }),
    await mara.find({ by: "grep", pattern: "third stair", literal: true }),
  ]) {
    expect(answer).not.toContain("tomas");
    expect(answer).not.toContain(SECRET);
  }
  expect(await mara.write({ path: `${other}key.md`, op: "write", text: "gone\n" })).toContain("outside");

  // Her own folder she writes, reads back and finds.
  expect(await mara.write({ path: `${own}diary.md`, op: "write", text: "Fixture: the lamp smoked tonight.\n" })).not.toContain("outside");
  expect(await mara.read({ path: `${own}diary.md` })).toContain("the lamp smoked tonight");
  expect(await mara.find({ by: "grep", pattern: "lamp smoked", literal: true })).toContain(`${own}diary.md`);
  // The other levels stay in reach.
  expect(await mara.find({ by: "list", path: "@shipped/" })).not.toContain("outside");
});

test("a folder the host names unreached for an agent is reached by none of its file tools, a listing above it shows only that it is there, and the rest of the chat's level, its root files among it, stays in reach", async () => {
  const other = (await b.host.files.places(SCOPE, OTHER)).own!;
  expect(await tools(b.host.files, OTHER).write({ path: `${other}ledger.md`, op: "write", text: `${SECRET}\n` })).not.toContain("outside");
  const narrowed: FilesPort = { ...b.host.files, places: async (scope, agent) => {
    const places = await b.host.files.places(scope, agent);
    return agent?.definition === "mara" ? { ...places, unreached: [other] } : places;
  } };
  const mara = tools(narrowed, MARA);

  // Every way into it is refused, in words that say nothing of what it holds.
  for (const answer of [
    await mara.read({ path: `${other}ledger.md` }),
    await mara.read({ path: other }),
    await mara.find({ by: "list", path: other }),
    await mara.find({ by: "list", path: other.slice(0, -1) }),
    await mara.find({ by: "glob", pattern: "*.md", path: other }),
    await mara.find({ by: "grep", pattern: "third stair", literal: true, path: other }),
    await mara.write({ path: `${other}ledger.md`, op: "write", text: "gone\n" }),
    await mara.write({ path: `${other}new.md`, op: "write", text: "x\n" }),
  ]) {
    expect(answer).toContain("outside");
    expect(answer).not.toContain(SECRET);
  }
  expect(await mara.find({ by: "list", path: other })).not.toContain("ledger");
  // A search from above finds nothing in it; a listing of the folder above shows that it is there, and nothing of it.
  for (const answer of [await mara.find({ by: "glob", pattern: "**/*.md" }), await mara.find({ by: "grep", pattern: "third stair", literal: true }), await mara.find({ by: "list", depth: 5 })]) {
    expect(answer).not.toContain("ledger");
    expect(answer).not.toContain(SECRET);
  }
  const above = await mara.find({ by: "list", path: "workspace/agents/" });
  expect(above).toContain(other.slice(0, -1));
  expect(above).not.toContain("ledger");
  // The rest of the chat's level is in reach as before: its root files, and her own folder.
  expect(await mara.read({ path: "AGENTS.md" })).toContain("This chat is played slowly.");
  const own = (await narrowed.places(SCOPE, MARA)).own!;
  expect(await mara.write({ path: `${own}diary.md`, op: "write", text: "Fixture: the tide came in.\n" })).not.toContain("outside");
  expect(await mara.read({ path: `${own}diary.md` })).toContain("the tide came in");
  // The ledger is still there for its own agent.
  expect(await tools(b.host.files, OTHER).read({ path: `${other}ledger.md` })).toContain(SECRET);
});