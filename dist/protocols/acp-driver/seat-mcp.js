// CONTRACT-SPEC §6.3. The existing Pi MCP dispatcher owns protocol and grants.
// Negotiate a private loopback listener or use a stdio relay over a Unix socket.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { STATELESS_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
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
  function subscribe() {
    const headers = { authorization, host: "seat", accept: "text/event-stream",
      "mcp-session-id": session, "mcp-protocol-version": version };
    http.get({ socketPath, path: "/mcp", headers }, response => {
      if (response.statusCode !== 200) return response.resume();
      const lines = require("node:readline").createInterface({ input: response });
      lines.on("line", line => {
        if (line.startsWith("data: ")) process.stdout.write(line.slice(6) + "\n");
      });
      lines.on("error", () => process.exit(1));
    }).on("error", () => process.exit(1));
  }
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
          subscribe();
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
    #seatId;
    #socketDir;
    #token = randomBytes(32).toString("hex");
    #handler;
    #server;
    #streams = new Set();
    #closing;
    constructor(runDir, jail, seatId, dispatcher) {
        this.jail = jail;
        this.#seatId = seatId;
        this.#preferredSocket = join(runDir, "acp-mcp-" + randomBytes(10).toString("hex") + ".sock");
        this.#handler = this.#mount(dispatcher);
        this.#server = createServer((req, res) => {
            if (req.method !== "GET" || req.url !== "/mcp" || !req.headers.accept?.includes("text/event-stream"))
                return this.#handler.node(req, res);
            const headers = new Headers();
            for (const [key, value] of Object.entries(req.headers))
                if (typeof value === "string")
                    headers.set(key, value);
            const handler = this.#handler;
            // The common handler checks origin, grant, protocol and session before
            // reporting unsupported GET. Only a checked seat may subscribe here.
            if (!headers.has("mcp-session-id")) {
                res.writeHead(400).end();
                return;
            }
            const url = this.httpUrl ?? "http://seat/mcp";
            void handler(new Request(url, { headers })).then(reply => {
                if (handler !== this.#handler || res.destroyed) {
                    res.destroy();
                    return;
                }
                if (reply.status !== 405) {
                    res.writeHead(reply.status).end();
                    return;
                }
                this.#streams.add(res);
                res.once("close", () => this.#streams.delete(res));
                res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
                res.flushHeaders();
            }).catch(() => res.destroy());
        });
        Object.freeze(this);
    }
    #mount(dispatcher) {
        const expected = Buffer.from("Bearer " + this.#token);
        let claimed = false;
        return createMcpHttpHandler(dispatcher, request => {
            const value = Buffer.from(request.headers.get("authorization") ?? "");
            if (value.length !== expected.length || !timingSafeEqual(value, expected))
                return;
            if (!request.headers.has("mcp-session-id")) {
                if (claimed || request.method !== "POST")
                    return;
                if (request.headers.get("mcp-protocol-version") !== STATELESS_PROTOCOL_VERSION)
                    claimed = true;
            }
            return this.#seatId;
        });
    }
    // session/load and session/fork can establish a fresh MCP connection. Tear
    // down the previous grant, including outstanding requests, before rebinding.
    rebind(dispatcher) {
        if (this.#closing)
            throw new Error("acp_closed");
        this.#handler.close();
        for (const stream of this.#streams)
            stream.end();
        this.#streams.clear();
        this.#token = randomBytes(32).toString("hex");
        this.#handler = this.#mount(dispatcher);
    }
    toolsChanged() {
        const changed = JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
        for (const stream of this.#streams) {
            if (!stream.write("event: message\ndata: " + changed + "\n\n"))
                stream.end();
        }
    }
    get httpUrl() {
        const address = this.#server.address();
        if (address && typeof address !== "string")
            return "http://127.0.0.1:" + address.port + "/mcp";
    }
    get socket() {
        return this.#socketDir ? join(this.#socketDir, "s.sock") : this.#preferredSocket;
    }
    static async openHttp(jail, seatId, dispatcher) {
        const seat = new SeatMcp(dirname(jail), jail, seatId, dispatcher);
        try {
            seat.#server.listen(0, "127.0.0.1");
            await once(seat.#server, "listening");
            return seat;
        }
        catch (error) {
            await seat.close();
            throw error;
        }
    }
    static async open(runDir, jail, seatId, dispatcher) {
        const seat = new SeatMcp(runDir, jail, seatId, dispatcher);
        await seat.useRelay();
        return seat;
    }
    async useRelay() {
        if (this.#closing)
            throw new Error("acp_closed");
        if (this.#server.listening && !this.httpUrl)
            return;
        try {
            if (this.httpUrl)
                await this.#stop();
            const limit = process.platform === "darwin" ? 103 : 107;
            if (Buffer.byteLength(this.socket) > limit) {
                const prefix = join(resolve(tmpdir()), "rph-acp-");
                if (Buffer.byteLength(join(prefix + "XXXXXX", "s.sock")) > limit)
                    throw new Error("acp_socket_path_too_long");
                this.#socketDir = await mkdtemp(prefix);
                await chmod(this.#socketDir, 0o700);
            }
            if (this.#closing)
                throw new Error("acp_closed");
            this.#server.listen(this.socket);
            await once(this.#server, "listening");
            await chmod(this.socket, 0o600);
        }
        catch (error) {
            await this.close();
            throw error;
        }
    }
    static httpBinding(seat) {
        const url = seat.httpUrl;
        if (!url)
            throw new Error("acp_http_inactive");
        return { jail: seat.jail, url, server: { type: "http", name: "rph-seat", url,
                headers: [{ name: "Authorization", value: "Bearer " + seat.#token }] } };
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
    #stop() {
        const closed = new Promise(resolve => this.#server.close(() => resolve()));
        this.#server.closeAllConnections();
        return closed;
    }
    close() {
        return this.#closing ??= (async () => {
            const listening = this.#server.listening;
            const socket = listening && !this.httpUrl;
            try {
                this.#handler.close();
                if (listening)
                    await this.#stop();
            }
            finally {
                if (this.#socketDir)
                    await rm(this.#socketDir, { recursive: true, force: true });
                else if (socket)
                    await rm(this.socket, { force: true });
            }
        })();
    }
}
export { createRegistrySeatDispatcher } from "./registry.js";
//# sourceMappingURL=seat-mcp.js.map