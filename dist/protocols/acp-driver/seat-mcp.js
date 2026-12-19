// CONTRACT-SPEC §6.3. The existing Pi MCP dispatcher owns protocol and grants.
// ACP v1 accepts stdio servers but has no Unix socket field. Its child speaks
// stdio to this local relay, which can reach only this mount's HTTP socket.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createMcpHttpHandler } from "../mcp-server/transports.js";
// Self-contained for both compiled workers and source launches. The token
// travels in ACP's server env field, never argv, a URL or a file.
const relay = String.raw `
  const http = require("node:http");
  const socketPath = process.env.RPH_SEAT_SOCKET;
  const authorization = "Bearer " + process.env.RPH_SEAT_TOKEN;
  delete process.env.RPH_SEAT_TOKEN;
  if (!socketPath || !require("node:path").isAbsolute(socketPath)) process.exit(1);
  let session, version;
  function post(line) {
    return new Promise((resolve, reject) => {
      const headers = { authorization, host: "seat", "content-type": "application/json" };
      if (session) {
        headers["mcp-session-id"] = session;
        headers["mcp-protocol-version"] = version;
      }
      const request = http.request({ socketPath, method: "POST", path: "/mcp", headers }, response => {
        if (response.statusCode !== 200 && response.statusCode !== 202) return reject();
        if (response.headers["mcp-session-id"]) {
          session = response.headers["mcp-session-id"];
          version = response.headers["mcp-protocol-version"];
        }
        let body = "";
        response.setEncoding("utf8").on("data", data => body += data).on("error", reject).on("end", () => {
          if (body) process.stdout.write(body + "\n");
          resolve();
        });
      });
      request.on("error", reject).end(line);
    });
  }
  // Order the handshake, then let cancellations pass outstanding calls.
  (async () => {
    const lines = require("node:readline").createInterface({ input: process.stdin });
    for await (const line of lines) {
      if (!line.trim()) continue;
      const method = JSON.parse(line).method;
      if (!session || method === "notifications/initialized") await post(line);
      else void post(line).catch(() => process.exit(1));
    }
    process.exit(0);
  })().catch(() => process.exit(1));
`;
export class SeatMcp {
    jail;
    #preferredSocket;
    #socketDir;
    #token = randomBytes(32).toString("hex");
    #handler;
    #server;
    #closing;
    constructor(runDir, jail, seatId, dispatcher) {
        this.jail = jail;
        this.#preferredSocket = join(runDir, "acp-mcp-" + randomBytes(10).toString("hex") + ".sock");
        const expected = Buffer.from("Bearer " + this.#token);
        let claimed = false;
        this.#handler = createMcpHttpHandler(dispatcher, request => {
            const value = Buffer.from(request.headers.get("authorization") ?? "");
            if (value.length !== expected.length || !timingSafeEqual(value, expected))
                return;
            // A token grants exactly one MCP session. The handler checks the
            // server-issued session id on every subsequent authenticated request.
            if (!request.headers.has("mcp-session-id")) {
                if (claimed || request.method !== "POST")
                    return;
                claimed = true;
            }
            return seatId;
        });
        this.#server = createServer(this.#handler.node);
        Object.freeze(this);
    }
    get socket() {
        return this.#socketDir ? join(this.#socketDir, "s.sock") : this.#preferredSocket;
    }
    static async open(runDir, jail, seatId, dispatcher) {
        const bridge = new SeatMcp(runDir, jail, seatId, dispatcher);
        try {
            // Reserve the terminating NUL in sun_path and mkdtemp's six-byte suffix.
            const limit = process.platform === "darwin" ? 103 : 107;
            if (Buffer.byteLength(bridge.socket) > limit) {
                const prefix = join(resolve(tmpdir()), "rph-acp-");
                const fits = Buffer.byteLength(join(prefix + "XXXXXX", "s.sock")) <= limit;
                bridge.#socketDir = await mkdtemp(fits ? prefix : "/tmp/rph-acp-");
                await chmod(bridge.#socketDir, 0o700);
            }
            bridge.#server.listen(bridge.socket);
            await once(bridge.#server, "listening");
            await chmod(bridge.socket, 0o600);
            return bridge;
        }
        catch (error) {
            await bridge.close();
            throw error;
        }
    }
    // Private field access also enforces the brand at runtime. Session input
    // cannot impersonate a mount by supplying an arbitrary launch definition.
    static binding(seat) {
        return { jail: seat.jail, socket: seat.socket, server: {
                name: "rph-seat", command: process.execPath, args: ["-e", relay], env: [
                    { name: "RPH_SEAT_SOCKET", value: seat.socket },
                    { name: "RPH_SEAT_TOKEN", value: seat.#token },
                ],
            } };
    }
    close() {
        return this.#closing ??= (async () => {
            const listening = this.#server.listening;
            try {
                this.#handler.close();
                if (!listening)
                    return;
                const closed = new Promise(resolve => this.#server.close(() => resolve()));
                this.#server.closeAllConnections();
                await closed;
            }
            finally {
                if (this.#socketDir)
                    await rm(this.#socketDir, { recursive: true, force: true });
                else if (listening)
                    await rm(this.socket, { force: true });
            }
        })();
    }
}
//# sourceMappingURL=seat-mcp.js.map