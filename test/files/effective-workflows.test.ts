// §5.contracts. Invented overlays through the real folder port. The resolver
// stands for the authenticated Pi service, including a library declaration.
import { afterEach, expect, test } from "bun:test";
import type { ContractHeader, ContractsApi, Ref, TrustedChatScope } from "../../src/contract";
import { workflowOverlay, type WorkflowAccess } from "../../src/files/effective-workflows";
import { bench, type Bench, scope } from "./support";

let b: Bench | undefined;
afterEach(async () => { await b?.close(); b = undefined; });

const ref = (id: string, rev: string): Ref => ({ space: "bay", kind: "workflow", id, rev, digest: rev });
const who: TrustedChatScope = { ...scope, host: "h", principal: "a", grant: ref("g", "1"), generation: "g",
  path: { space: "bay", epoch: "e", branch: "b" } };
const library = ref("library", "4");
const effective: ContractHeader = {
  version: 1, definitions: { tally: { version: 4, storage: "document", fields: { amount: "number" } } },
  uses: [{ id: "total", definition: "tally@4", before: ["count"], role: "counter", scope: "bin", fresh: "pinned", require: "present" }],
};
function access(host: Bench["host"]): WorkflowAccess {
  return { files: host.files, limits: { scan: 50, documentBytes: 10000 },
    visible: f => f.name !== "private", workflowRef: (_, w) => ref(w.name, w.source.hash) };
}

test("current overlays, authorized origins and explicit empty declarations follow the exact file revision", async () => {
  const custom = "---\nmodes: [sum]\ncontracts:\n  version: 1\n  definitions: {}\n  uses: " + JSON.stringify(effective.uses) + "\n---\n";
  b = await bench({
    global: { ".workflows/bins.md": "old", ".workflows/inactive.md": "", ".workflows/private.md": "" },
    chat: { "workflows/bins.md": custom, "workflows/free.md": "", "config.yml": "stack: {off: [workflows/inactive]}" },
  });
  const a = access(b.host);
  const first = await workflowOverlay(who, a);
  expect(first.workflow("bins")?.header.contracts).toMatchObject({ ...effective, definitions: {} });
  expect(first.workflows().map(w => w.name)).toEqual(["bins", "free"]);
  const api: Pick<ContractsApi, "resolve"> = {
    async resolve(s, source) {
      expect(s).toBe(who);
      const empty = source.id === "free";
      const origins: Record<string, Ref> = empty ? {} : { tally: library };
      return { status: "resolved", source, digest: source.rev, effective: empty ? { version: 1, definitions: {}, uses: [] } : effective,
        origins };
    },
  };
  const [bins, free] = await first.effectiveWorkflows(api);
  expect(bins).toMatchObject({ level: "chat", replaces: [{ level: "global" }], header: { modes: ["sum"], contracts: effective },
    resolution: { source: first.source("bins"), origins: { tally: library } }, checks: [] });
  expect(free?.header).toEqual({});
  expect(free?.resolution).toMatchObject({ status: "resolved", effective: { uses: [] } });
  expect(await first.resolve("absent", api)).toEqual({ status: "unresolved" });
  await b.put("chat", "workflows/bins.md", custom + "2");
  const second = await workflowOverlay(who, a);
  expect(second.source("bins")?.rev).not.toBe(first.source("bins")?.rev);
  expect(await second.resolve("bins", { resolve: () => first.resolve("bins", api) })).toEqual({ status: "unresolved" });
  expect((await second.effectiveWorkflows({ async resolve() { return { status: "forbidden" }; } }))).toEqual([]);
  await b.drop("chat", "workflows/bins.md");
  expect((await workflowOverlay(who, a)).workflow("bins")?.source.level).toBe("global");
  const { chat, turn, ...rest } = who;
  expect((await workflowOverlay({ ...rest, chat: undefined }, a)).workflow("inactive")).toBeDefined();
});

test("an invalid, unreadable or unverified override never selects an empty or lower declaration", async () => {
  b = await bench({ global: { ".workflows/delta.md": "" }, chat: {
    "workflows/delta.md": "---\ncontracts: [\n", "workflows/odd.md": "---\ncontracts: null\nwhen: [1]\nmodes: [2]\n---",
  } });
  const a = access(b.host);
  const overlay = await workflowOverlay(who, a);
  expect(overlay.workflow("delta")).toBeUndefined();
  const [broken, invalid] = await overlay.effectiveWorkflows({ async resolve(_, source) {
    expect(source.id).toBe("odd");
    return { status: "invalid", source, errors: [{ origin: source, code: "type", field: "contracts", remedy: "type" }] };
  } });
  expect(broken).toMatchObject({ level: "chat", resolution: { status: "unresolved" } });
  expect(invalid?.header).toEqual({ when: [1], modes: [2] });
  expect(invalid?.resolution).toMatchObject({ status: "invalid", errors: [{ code: "type" }] });
  expect((await workflowOverlay(who, { ...a, limits: { ...a.limits, documentBytes: 1 } })).workflows()).toEqual([]);
  await expect(workflowOverlay(who, { ...a, limits: { ...a.limits, scan: 1 } })).rejects.toThrow("unresolved");
});
