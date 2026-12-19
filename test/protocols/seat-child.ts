// CONTRACT-SPEC §6.3. Invented ACP binary and descendant. Exercise the
// actual supplied stdio server definition, with no real account or tools.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, createWriteStream, readdirSync, statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { McpClient, McpError, StdioTransport } from "@earendil-works/pi-mcp";
import { createAcpServer, type AcpNew } from "../../src/protocols/index.ts";

const grandchild = spawn(process.execPath, ["-e", `
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1000);
  process.stdout.write("ready");
`, "stubborn-acp-grandchild"], { stdio: ["ignore", "pipe", "ignore"] });
await once(grandchild.stdout, "data");
grandchild.stdout.destroy();

function status(socketPath: string, authorization?: string) {
  return new Promise<number | undefined>((resolve, reject) => {
    httpRequest({ socketPath, method: "POST", path: "/mcp", headers: authorization ? { authorization } : {} }, res => {
      res.resume();
      resolve(res.statusCode);
    }).on("error", reject).end();
  });
}

let request: AcpNew;
async function inspect() {
  const { cwd, mcpServers } = request;
  const [server] = mcpServers;
  const env = Object.fromEntries((server.env as { name: string; value: string }[]).map(e => [e.name, e.value]));
  const socket = env.RPH_SEAT_SOCKET;
  const info = {
    cwd, launch: process.cwd(), files: readdirSync(cwd), mode: statSync(cwd).mode & 0o777, socket,
    socketMode: statSync(socket).mode & 0o777, isSocket: statSync(socket).isSocket(),
    random: /^[a-f0-9]{64}$/.test(env.RPH_SEAT_TOKEN), names: mcpServers.map(s => s.name),
    missing: await status(socket), wrong: await status(socket, "Bearer " + "0".repeat(64)),
  };
  const client = new McpClient({ name: "example", version: "1" });
  try {
    await client.connect(new StdioTransport({
      command: String(server.command), args: server.args as string[], env, inheritEnv: false,
    }));
    const result = await client.callTool("rph_bootstrap");
    const reused = await status(socket, "Bearer " + env.RPH_SEAT_TOKEN);
    return { ...info, result: result.structuredContent, reused };
  } finally { await client.close(); }
}

// Bun duplicates the descriptor behind process.stdout. Write directly
// through fd 1 so "lost" can sever that pipe while the process stays alive.
const output = createWriteStream("", { fd: 1, autoClose: false });
createAcpServer({
  async newSession(input) {
    request = input;
    return { sessionId: "invented", models: { currentModelId: "ink" } };
  },
  async loadSession(input) {
    request = input;
    return { models: { currentModelId: "loaded" } };
  },
  async prompt({ prompt }, run) {
    const op = prompt[0].text;
    await run.update({ sessionUpdate: "tool_call", toolCallId: "info", grandchild: grandchild.pid,
      ...(op === "inspect" ? await inspect() : {}) });
    if (op === "auth") throw new McpError(-32000, "authentication required");
    if (op === "quota") throw new McpError(429, "quota exceeded");
    if (op === "exit") process.exit(17);
    if (op === "lost") closeSync(1);
    if (op === "invalid") output.write("!invalid\n");
    if (op === "wait" || op === "invalid" || op === "lost") await once(run.signal, "abort");
    await run.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "blue" } });
    return { stopReason: "end_turn", _meta: { effort: "high" } };
  },
}, { input: process.stdin, output });
