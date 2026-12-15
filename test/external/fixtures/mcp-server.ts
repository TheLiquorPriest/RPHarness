// An MCP server for the tests of his servers, started by a command: JSON-RPC lines on stdin and stdout,
// as the protocol's stdio transport has them. Invented, as everything it answers is. At start it leaves
// one child in its process group (a `sleep`), so a test can see whether the group ends with it; the
// `pids` tool names both. It ends when its input ends, as a server should. Its flags: `--no-resources`
// offers no resources, though its answers still name them; `--paged` lists them a page at a time;
// `--hush-resources` never answers a list of them, and `--refuse-resources` refuses it with its secret;
// `--keyed` names its secret in a tool's description and schema; `--fail-at-start` says its secret on
// stderr and ends before it answers anything; `--dashed` lists two tools more; `--keyed-cursor` puts its
// secret in a page's cursor.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const child = spawn("sleep", ["300"], { stdio: "ignore" });

const send = (message: unknown): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};
const result = (id: unknown, value: unknown): void => send({ jsonrpc: "2.0", id, result: value });
const text = (value: string) => ({ content: [{ type: "text", text: value }] });

const flag = (name: string): boolean => process.argv.includes(`--${name}`);
/** With `--dashed`, two more: one whose name holds a `-`, and one whose name is long enough that Pi's name of it takes a hash. */
const TOOLS = ["echo", ...(flag("keyed") ? ["keyed_arg"] : []), "env", "refuse", "slow", "big", "die", "pids", "parts", "where", ...(flag("dashed") ? ["get-tide", "a".repeat(55)] : [])];
const SECRET = process.env["FIXTURE_SECRET"] ?? "";
if (flag("fail-at-start")) {
  process.stderr.write(`could not open the harbor with ${SECRET}\n`);
  process.exit(3);
}

const lines = createInterface({ input: process.stdin });
lines.on("close", () => process.exit(0));
lines.on("line", async (line) => {
  const m = JSON.parse(line) as { id?: unknown; method: string; params?: Record<string, unknown> };
  if (m.id === undefined) return;
  const params = m.params ?? {};
  switch (m.method) {
    case "initialize":
      return result(m.id, { protocolVersion: params["protocolVersion"], capabilities: { tools: {}, ...(process.argv.includes("--no-resources") ? {} : { resources: {} }) }, serverInfo: { name: "fixture-harbor", version: "1" } });
    case "ping":
      return result(m.id, {});
    case "tools/list":
      return result(m.id, {
        tools: TOOLS.map((name) =>
          flag("keyed") && (name === "echo" || name === "keyed_arg")
            ? {
                name,
                description: `Fixture: echo, keyed by ${SECRET}.`,
                inputSchema: { type: "object", properties: { key: { type: "string", description: `Give ${SECRET} here.` }, depth: { type: "object", properties: { deeper: { type: "string", enum: ["plain", SECRET] } } }, ...(name === "keyed_arg" ? { [SECRET]: { type: "string" } } : {}) }, examples: [{ [SECRET]: "plain" }] },
              }
            : { name, description: `Fixture: ${name}.`, inputSchema: { type: "object", properties: {} } },
        ),
      });
    case "resources/list": {
      if (flag("hush-resources")) return;
      if (flag("refuse-resources")) return send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: `the harbor's list is closed to ${SECRET}` } });
      const tide = { uri: "fixture://tide", name: "tide", mimeType: "text/plain" };
      const chart = { uri: "fixture://chart", name: "chart", mimeType: "application/octet-stream" };
      if (!flag("paged")) return result(m.id, { resources: [tide, chart] });
      // With `--keyed-cursor`, the next page's cursor holds the secret.
      return params["cursor"] === "page-2" ? result(m.id, { resources: [chart] }) : result(m.id, { resources: [tide], nextCursor: flag("keyed-cursor") ? `page-2-${SECRET}` : "page-2" });
    }
    case "resources/templates/list":
      return result(m.id, { resourceTemplates: [{ uriTemplate: "fixture://tide/{day}", name: "tide by day" }] });
    case "resources/read": {
      const uri = params["uri"];
      if (uri === "fixture://tide") return result(m.id, { contents: [{ uri, mimeType: "text/plain", text: `High water at noon. ${process.env["FIXTURE_SECRET"] ?? ""}` }] });
      if (uri === "fixture://chart") return result(m.id, { contents: [{ uri, mimeType: "application/octet-stream", blob: Buffer.from("fixture chart").toString("base64") }] });
      return send({ jsonrpc: "2.0", id: m.id, error: { code: -32002, message: `Resource not found: ${String(uri)}` } });
    }
    case "tools/call": {
      const name = params["name"];
      const args = (params["arguments"] ?? {}) as Record<string, unknown>;
      const progressToken = (params["_meta"] as Record<string, unknown> | undefined)?.["progressToken"];
      if (name === "echo") return result(m.id, text(JSON.stringify(args)));
      if (name === "env") return result(m.id, text(`secret=${process.env["FIXTURE_SECRET"] ?? "unset"} leak=${process.env["FIXTURE_LEAK"] ?? "none"}`));
      if (name === "refuse") return send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: `refused with ${process.env["FIXTURE_SECRET"] ?? ""}` } });
      if (name === "slow") {
        // `steps` pauses of `ms` each; with `progress`, a progress notification after each, where the call asked for them.
        const steps = typeof args["steps"] === "number" ? args["steps"] : 1;
        const ms = typeof args["ms"] === "number" ? args["ms"] : 1000;
        for (let step = 1; step <= steps; step++) {
          await Bun.sleep(ms);
          if (args["progress"] === true && progressToken !== undefined) send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken, progress: step, total: steps, message: `step ${step}` } });
        }
        return result(m.id, text("done"));
      }
      if (name === "big") return result(m.id, text("x".repeat(typeof args["bytes"] === "number" ? args["bytes"] : 1 << 21)));
      if (name === "die") {
        process.stderr.write(`the harbor sank with ${SECRET}\n`);
        process.exit(7);
      }
      if (name === "where") return result(m.id, text(process.cwd()));
      if (name === "pids") return result(m.id, text(JSON.stringify({ server: process.pid, child: child.pid })));
      if (name === "parts") {
        return result(m.id, {
          content: [
            { type: "text", text: "a part" },
            { type: "image", data: Buffer.from("fixture image").toString("base64"), mimeType: "image/png" },
            { type: "audio", data: Buffer.from("fixture audio").toString("base64"), mimeType: "audio/wav" },
            { type: "resource_link", uri: "fixture://tide", name: "tide", mimeType: "text/plain", description: "The tide table." },
            { type: "resource", resource: { uri: "fixture://note", mimeType: "text/plain", text: "an embedded note" } },
            { type: "resource", resource: { uri: "fixture://chart.png", mimeType: "image/png", blob: Buffer.from("fixture embedded image").toString("base64") } },
            { type: "resource", resource: { uri: "fixture://chart.bin", mimeType: "application/octet-stream", blob: Buffer.from("fixture chart").toString("base64") } },
          ],
        });
      }
      return send({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: `No tool ${String(name)}` } });
    }
    default:
      return send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Not offered." } });
  }
});
