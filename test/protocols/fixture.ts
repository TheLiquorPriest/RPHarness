// PLAN.md §§4.4–4.5. Invented Pi MCP service and ACP process, no model or account.
import {
  createAcpServer, createMcpStdioServer, McpActionRegistry, McpDispatcher, mcpResult,
  type AcpServerBackend, type McpServerBackend,
} from "../../src/protocols/index.ts";

export function fixture(extra = 0) {
  const backend: McpServerBackend = {
    bootstrap: (_args, { principal }) => mcpResult({ ok: true, principal: principal ?? null }),
    guidance: () => mcpResult({ version: "draft" }),
    resume: args => mcpResult({ resumed: args.id }),
    approvalStatus: () => mcpResult({ pending: true }),
    async listResources() { return { resources: [{ name: "folio", key: "k/1", revision: "v1" }] }; },
    async readResource(pin) { return pin.key === "k/1" ? { ...pin, revision: "v1", text: "owl" } : undefined; },
  };
  const registry = new McpActionRegistry(backend, extra ? 100 : 5);
  if (extra) registry.registerDomainActions("shelf", Array.from({ length: extra }, (_, index) => ({
    name: "book_" + index, inputSchema: { type: "object" }, call: () => mcpResult({ index }),
  })));
  registry.registerDomainActions("desk", [{
    name: "echo", description: "Echo a label.",
    inputSchema: { type: "object", properties: { label: { type: "string", "x-mcp-header": "label" } }, required: ["label"] },
    call: args => mcpResult({ echo: args.label }),
  }]);
  return new McpDispatcher(registry);
}

const agent: AcpServerBackend = {
  async newSession() { return { sessionId: "one" }; },
  async loadSession({ sessionId }, run) {
    await run.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "old" } });
    return { loaded: sessionId };
  },
  async prompt(params, run) {
    const content = params.prompt[0];
    if (content?.type === "text" && content.text === "wait") {
      await run.update({ sessionUpdate: "tool_call", toolCallId: "wait" });
      if (!run.signal.aborted) await new Promise<void>(done =>
        run.signal.addEventListener("abort", () => done(), { once: true }));
      return { stopReason: "end_turn" };
    }
    await run.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "ink" } });
    await run.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "A" } });
    await run.update({ sessionUpdate: "tool_call", toolCallId: "stamp", status: "pending" });
    const { outcome } = await run.requestPermission({
      toolCall: { toolCallId: "stamp", title: "stamp" },
      options: [
        { kind: "allow_always", optionId: "always", name: "always" },
        { kind: "allow_once", optionId: "yes", name: "yes" },
        { kind: "reject_once", optionId: "no", name: "no" },
      ],
    });
    if (outcome.outcome !== "selected" || outcome.optionId !== "yes") return { stopReason: "refusal" };
    await run.update({ sessionUpdate: "tool_call_update", toolCallId: "stamp", status: "completed" });
    await run.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: " 🌲" } });
    return { stopReason: "end_turn" };
  },
};

if (process.argv[2] === "mock-acp") createAcpServer(agent);
if (process.argv[2] === "mock-mcp") createMcpStdioServer(fixture());
