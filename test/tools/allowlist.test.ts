// CONTRACT §5.2. Invented tools and Pi AI calls exercise Pi Durable's real
// registry, conversation filters, tool controls and nested ToolTask hooks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AgentDoc, defineTool, type ConversationId } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { guidanceText, result } from "../../src/tools/files/guidance-text.ts";
import { createToolAllowlistGuardExtension, filterToolsByAllowlist, isToolAllowedForSeat,
  type SeatToolAllowlist } from "../../src/tools/files/search.ts";
import { call, ctx, done, messages, output, session } from "./session.ts";

test("seat overrides narrow the resolved agent without dropping deferred tools", () => {
  const policy = { chart: "on", erase: "off", atlas: "deferred" } as const;
  const tools = [{ name: "chart" }, { name: "erase" }, { name: "atlas" }];
  assert.deepEqual(filterToolsByAllowlist(tools, policy), [tools[0], tools[2]]);
  assert(isToolAllowedForSeat("chart"));
  assert(isToolAllowedForSeat("inherited", policy));
  assert(!isToolAllowedForSeat("erase", policy));
});

for (const source of ["selection", "remove", "override"] as const) test(
  source + " hides disabled tools and guides and fences direct and nested calls", async () => {
    const policy = new Map<ConversationId, SeatToolAllowlist>();
    const guard = createToolAllowlistGuardExtension(id => policy.get(id));
    let effects = 0;
    const tool = (name: string, deferred = false) => defineTool({
      name, ...(deferred ? { deferred: true } : {}),
      description: "invented navigation " + name, parameters: obj({}), structuredOutputSchema: {},
      async execute() { effects++; return result({ invoked: name }); },
    });
    const disabled = tool("map__erase");
    const hidden = tool("secret__index", true);
    const available = tool("map__browse", true);
    const relay = defineTool({
      name: "relay", description: "invented nested call", parameters: obj({}), structuredOutputSchema: {},
      async execute(_, api, context) {
        const nested = await api.executeTool(disabled.name, {}, context);
        return { ...result({ error: nested.isError, code: nested.diagnostics[0]?.code }),
          control: { addTools: [disabled.name, hidden.name] } };
      },
    });
    const reads: string[] = [];
    const shipped = guidanceText();
    const text = { ...shipped, tool(name: string) {
      reads.push(name);
      return name.endsWith(".guide") ? "invented guide for " + name : shipped.tool(name);
    } };
    const s = await session({ text, codemode: {} }, [
      { name: "maps", tools: [disabled, hidden, available, relay] }, ...(source === "override" ? [guard] : []),
    ]);
    try {
      const denied = [disabled.name, hidden.name];
      if (source === "override") {
        policy.set(s.root.id, { map__erase: "off", secret__index: "off", map__browse: "deferred" });
      } else await s.harness.commit(async tx => {
        const agent = await tx.doc(AgentDoc, s.root.id);
        agent.tools = source === "selection" ? ["tool_search", "codemode", relay.name, available.name] : { remove: denied };
      }, ctx);

      const search = (query: string) => s.invoke("tool_search", { query, schemas: true }).then(JSON.parse);
      const matches = (await search("navigation")).matches;
      assert(matches.some((item: { name: string }) => item.name === available.name));
      for (const name of denied) {
        assert(!JSON.stringify(matches).includes(name));
        assert.deepEqual(JSON.parse(await s.invoke("tool_search", { guide: name })), { found: false });
        assert.deepEqual(await search(name + " guide"), { matches: [] });
        assert(!reads.some(read => read.startsWith(name)));
      }
      const script = (code: string) => s.invoke("codemode", { code });
      const found = await script(`return [Object.keys(tools), ALL_TOOLS, await searchTools("navigation"),
        await describeTool("secret__index"), await describeNamespace("map")]`);
      assert.match(found, /map__browse/);
      assert.doesNotMatch(found, /map__erase|secret__index/);
      assert.deepEqual(JSON.parse(await s.invoke(disabled.name, {})), { code: "tool_forbidden" });
      assert.deepEqual(JSON.parse(await s.invoke("relay", {})), { error: true, code: "tool_forbidden" });
      for (const code of ["return await tools.map.erase({})", "return await tools.Secret.index({})"]) {
        assert.match(await script(code), /tool_forbidden/);
        const last = (await messages(s.root)).findLast(m => m.role === "toolResult");
        assert(last?.role === "toolResult" && last.isError);
        assert.equal((last.details as { code: string }).code, "tool_forbidden");
      }
      assert.equal(effects, 0);
      const state = await s.harness.snapshot(AgentDoc, s.root.id, ctx);
      assert.deepEqual(state?.modelTools, { add: [available.name] });
      assert.deepEqual(state?.tools, source === "override" ? undefined : source === "selection"
        ? ["tool_search", "codemode", relay.name, available.name] : { remove: denied });
      assert.match(await s.invoke(available.name, {}), /map__browse/);
      // A second seat on the same registry retains its own selection.
      const peer = await s.harness.createConversation({ ownership: { kind: "ownerless" }, agent: { model: state?.model } }, ctx);
      s.faux.setResponses([call(disabled.name, {}), done]);
      await (await peer.submit({ type: "input", content: "invented peer" }, ctx)).wait(ctx);
      assert.equal(JSON.parse(await output(peer, disabled.name)).invoked, disabled.name);
      assert.equal(effects, 2);
    } finally { await s.close(); }
  });
