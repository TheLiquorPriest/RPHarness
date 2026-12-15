// Workflows as guidance: `<workflows>/<name>.md` at each level that gives the folder, the nearest of
// a name in force; its header's `when`, `situations` and `phases` read, a host's own field kept and
// never reported, a malformed one a problem at its line; `stack.off` and a rule's `needs:` naming it
// as `workflows/<name>`; and the briefing of a definition given it handed each workflow whose
// `situations:` hold, its body whole. Every text is invented.

import { afterEach, expect, test } from "bun:test";
import { loadGuidance } from "../../src/files/index";
import { effectiveWorkflow, parseWorkflow } from "../../src/files/workflows";
import { resolveHeader, type Library } from "../../src/artifacts/declarations";
import type { Bench } from "./support";
import { bench, scope } from "./support";

let b: Bench | undefined;
afterEach(async () => {
  await b?.close();
  b = undefined;
});

const LEAD = "---\ndescription: A lead that is handed the briefing.\nreads: [rules]\ngiven: [briefing]\n---\nThe lead.\n";

test("a workflow's header is read, a host's own field kept, and what does not read is a problem at its line", async () => {
  b = await bench({
    global: {
      ".workflows/tide-call.md": "---\nwhen: a look-up and one answer, then write\nphases:\n  get: Find what the scene needs.\n  moment: { line: Play the moment at the table., skills: [knots] }\n  reply: Write the reply.\nmodes: [swipe]\n---\n\nFollow the tide.\n",
      ".workflows/broken-bits.md": "---\nwhen: [not, a, line]\nsituations: { edit: yes }\nphases:\n  Bad Name: Shouted.\n  empty: { skills: [knots] }\n  fine: Kept.\n---\nStill here.\n",
    },
  });
  const g = loadGuidance(b.host.files, scope);
  const tide = await g.workflow("tide-call");
  expect(tide).toMatchObject({
    name: "tide-call",
    when: "a look-up and one answer, then write",
    phases: [
      { name: "get", line: "Find what the scene needs." },
      { name: "moment", line: "Play the moment at the table.", skills: ["knots"] },
      { name: "reply", line: "Write the reply." },
    ],
    header: { modes: ["swipe"] },
    source: { path: "@global/.workflows/tide-call.md", level: "global" },
  });
  expect(tide?.situations).toBeUndefined();
  expect(tide?.body).toBe("\nFollow the tide.\n");

  const broken = await g.workflow("broken-bits");
  expect(broken).toMatchObject({ phases: [{ name: "fine", line: "Kept." }], body: "Still here.\n" });
  expect(broken?.when).toBeUndefined();
  expect(broken?.situations).toBeUndefined();
  const problems = (await g.problems()).filter((p) => p.path.endsWith("broken-bits.md")).map((p) => p.line);
  // `when` on line 2, `situations` on 3, the phase `Bad Name` on 5 and `empty` on 6; `modes:` on the other is never reported.
  expect(problems.sort()).toEqual([2, 3, 5, 6]);
  expect((await g.problems()).filter((p) => p.path.endsWith("tide-call.md"))).toEqual([]);
  expect((await g.workflows()).map((w) => w.name)).toEqual(["broken-bits", "tide-call"]);
});

test("the nearest file of a name is in force; `stack.off` switches one off; a rule's `needs:` names one", async () => {
  b = await bench({
    global: {
      ".workflows/drift.md": "---\nwhen: the global drift\n---\nGlobal.\n",
      ".workflows/ebb.md": "---\nwhen: the ebb\n---\nEbb.\n",
      ".agents/lead.md": LEAD,
      ".rules/with-drift.md": "---\ndescription: Holds while drift does.\nagents: [lead]\nneeds: [workflows/drift]\n---\nWith drift.\n",
      ".rules/with-ebb.md": "---\ndescription: Holds while ebb does.\nagents: [lead]\nneeds: [workflows/ebb]\n---\nWith ebb.\n",
    },
    chat: {
      "workflows/drift.md": "---\nwhen: the chat's own drift\n---\nChat.\n",
      "config.yml": "stack:\n  off: [workflows/ebb]\n",
    },
  });
  const g = loadGuidance(b.host.files, scope);
  expect(await g.workflow("drift")).toMatchObject({ when: "the chat's own drift", source: { path: "workflows/drift.md", level: "chat" }, replaces: [{ level: "global", path: "@global/.workflows/drift.md" }] });
  expect(await g.workflow("ebb")).toBeUndefined();
  expect((await g.workflows()).map((w) => w.name)).toEqual(["drift"]);
  const rules = await g.rules();
  expect(rules.find((r) => r.name === "with-drift")?.inForce).toBe(true);
  expect(rules.find((r) => r.name === "with-ebb")).toMatchObject({ inForce: false, why: "needs" });
});

test("the briefing is handed each workflow whose situations hold, its body whole; with none asked, every one that names any", async () => {
  b = await bench({
    global: {
      ".agents/lead.md": LEAD,
      ".agents/helper.md": "---\ndescription: Is handed no briefing.\nreads: [rules]\n---\nThe helper.\n",
      ".workflows/after-edit.md": "---\nsituations: [edit, saved-differs]\nmodes: [x]\n---\n\nSee what the edit changed first.\n",
      ".workflows/chosen.md": "---\nwhen: always chosen, never handed\n---\nChosen.\n",
    },
  });
  const g = loadGuidance(b.host.files, scope);
  const handed = (await g.stack("lead", { situations: ["new", "edit"] })).entries.filter((e) => e.kind === "workflow");
  expect(handed).toEqual([
    {
      part: "workflows/after-edit",
      kind: "workflow",
      where: "briefing",
      path: "@global/.workflows/after-edit.md",
      level: "global",
      hash: expect.any(String),
      replaces: [],
      text: "See what the edit changed first.",
      situations: ["edit"],
    },
  ]);
  expect((await g.stack("lead", { situations: ["new"] })).entries.some((e) => e.kind === "workflow")).toBe(false);
  expect((await g.stack("lead")).entries.filter((e) => e.kind === "workflow").map((e) => [e.part, e.situations])).toEqual([["workflows/after-edit", ["edit", "saved-differs"]]]);
  expect((await g.stack("helper", { situations: ["edit"] })).entries.some((e) => e.kind === "workflow")).toBe(false);
});

const registry = { rev: "1", actions: ["arrive"], roles: ["warden"], predicates: ["count"] };
const limits = { rows: 2, scan: 3, chunk: 8, bytes: 4096, nodes: 500, documentBytes: 8192, depth: 20 };
const source = { kind: "workflow", space: "local", rev: "1", id: "test", digest: "one" };
const library: Library = {
  lookup: (name, version) => name === "record" && version === 2
    ? { origin: source, definition: { storage: "document", version, fields: { color: "text" } } } : undefined,
  scope: n => n === "day",
  predicate: n => n === "count" ? "number" : undefined,
};
const use = { id: "start", definition: "record@2", role: "warden", scope: "day", fresh: "current",
  require: "present", before: ["arrive"], when: { field: "count", op: "gte", value: 2 } };
const data = { version: 1, definitions: {}, uses: [use] };

test("the effective file supplies contracts, including reusable definitions, without reviving an overridden requirement", async () => {
  b = await bench({
    global: { ".workflows/route.md": "---\ncontracts: " + JSON.stringify(data) + "\n---\n" },
    chat: { "workflows/route.md": "---\ncontracts: { version: 3, definitions: {}, uses: [] }\n---\n" },
  });
  const read = async () => effectiveWorkflow("local", (await loadGuidance(b!.host.files, scope).workflow("route"))!, registry, library, limits);
  expect((await read()).resolution).toMatchObject({ status: "invalid" });
  await b.drop("chat", "workflows/route.md");
  expect(await read()).toMatchObject({ header: { contracts: { definitions: { record: { version: 2 } } } },
    resolution: { status: "resolved", origins: { record: source } } });
  await b.put("chat", "workflows/route.md", "---\ncontracts: { version: 1, uses: [], definitions: {}, uses: [] }\n---\n");
  expect(await loadGuidance(b.host.files, scope).workflow("route")).toBeUndefined();
});

test("declaration checks reject drift, unsupported conditions, cyclic data and ambiguous keys", () => {
  const resolve = (v: unknown) => resolveHeader(source, v, registry, library, limits);
  const cyclic: Record<string, unknown> = {};
  cyclic.loop = cyclic;
  for (const change of [{ role: "other" }, { require: "approved" }, { before: [] }, { before: ["other"] },
    { definition: "../record@2" }, { definition: "record@1" }, { when: { ...use.when, value: "2" } },
    { when: { ...use.when, op: "run" } }, { scope: "other" }]) {
    expect(resolve({ ...data, uses: [{ ...use, ...change }] }).status).toBe("invalid");
  }
  for (const def of [{ fields: { color: "number" } }, { fields: cyclic }, { parts: [{ key: "a", type: "text", repeat: "xNN", min: 3, max: 1 }] },
    { parts: [{ key: "a", type: "text" }, { key: "a", type: "text" }] }]) {
    expect(resolve({ ...data, definitions: { record: { storage: "document", version: 2, ...def } } }).status).toBe("invalid");
  }
  expect(resolve({ ...data, uses: [use, use] }).status).toBe("invalid");
  expect(resolve(undefined)).toMatchObject({ status: "resolved", effective: { uses: [] } });
});

test("existing descriptions and ordinary front matter survive a contract between header fields", async () => {
  for (const path of [".tools/write_reply.md", ".tools/file_write.guide.md", ".rules/improvising.md"]) {
    const original = (await Bun.file(new URL("../../guidance/" + path, import.meta.url)).text()).split("\n---")[0]!;
    const lines = original.split("\n");
    const expected = Bun.YAML.parse(lines.slice(1).join("\n")) as Record<string, unknown>;
    lines.splice(2, 0, "contracts: " + JSON.stringify(data));
    lines.push("---");
    const text = lines.join("\n");
    const result = parseWorkflow({ path, status: "read", text, kind: "yours", level: "global", start: 1, end: lines.length,
      lines: lines.length, bytes: Buffer.byteLength(text), hash: "test", modified: 1 }, "test", []);
    expect(result.problems).toEqual([]);
    expect(result.workflow?.header).toEqual({ ...expected, contracts: data });
  }
});
