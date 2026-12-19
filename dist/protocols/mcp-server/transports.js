// PLAN.md §4.4. Pi MCP specifies the two revisions and their JSON-RPC types.
// Supply the listening side for stdio, Fetch, Chord HTTP and node:http.
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { isJsonRpcRequest, LATEST_PROTOCOL_VERSION as legacy, McpError, STATELESS_PROTOCOL_VERSION as stateless, } from "@earendil-works/pi-mcp";
import { failure, ndjson, object } from "../rpc.js";
import { McpSession, requestVersion } from "./protocol.js";
export function createMcpStdioServer(dispatcher, streams) {
    const session = new McpSession();
    const lifetime = new AbortController();
    return ndjson(streams, input => dispatcher.dispatch(input, session, undefined, lifetime.signal), () => {
        lifetime.abort();
        session.close();
    });
}
function headerValue(value) {
    if (/^[\x20-\x7e]*$/.test(value) && value.trim() === value && !/^=\?base64\?.*\?=$/.test(value))
        return value;
    return "=?base64?" + Buffer.from(value).toString("base64") + "?=";
}
// Pi mirrors schema-marked parameters in stateless requests. Compare them
// before dispatch, since a header mismatch can cause a client to retry.
function matchingParams(headers, schema, args) {
    const expected = new Map();
    function visit(node, values) {
        if (!object(node) || !object(node.properties) || !object(values))
            return;
        for (const [key, property] of Object.entries(node.properties)) {
            if (!object(property) || !Object.hasOwn(values, key))
                continue;
            const value = values[key], header = property["x-mcp-header"];
            if (typeof header === "string" && (typeof value === "string" ||
                typeof value === "boolean" || Number.isInteger(value)))
                expected.set("mcp-param-" + header.toLowerCase(), headerValue(String(value)));
            visit(property, value);
        }
    }
    visit(schema, args);
    for (const [key, value] of headers) {
        if (!key.startsWith("mcp-param-"))
            continue;
        if (expected.get(key) !== value)
            return false;
        expected.delete(key);
    }
    return expected.size === 0;
}
// Mount behind the host's origin and access checks. The optional authenticator
// returns a stable principal id on every request, including DELETE.
export function createMcpHttpHandler(dispatcher, auth, idleMs = 30 * 60_000) {
    const lifetime = new AbortController();
    const sessions = new Map();
    const remove = (id) => {
        const session = sessions.get(id);
        if (!session)
            return;
        clearTimeout(session.timer);
        sessions.delete(id);
        session.state.close();
    };
    async function handle(request, chordId) {
        const { headers, method } = request;
        const url = new URL(request.url);
        const status = (status) => new Response(null, { status });
        if (lifetime.signal.aborted)
            return status(503);
        if (url.pathname !== "/mcp")
            return status(404);
        if (headers.has("origin") && headers.get("origin") !== url.origin)
            return status(403);
        const principal = auth ? await auth(request) : chordId;
        if (auth && !principal)
            return status(401);
        const version = headers.get("MCP-Protocol-Version");
        if (version !== null && version !== legacy && version !== stateless)
            return status(400);
        const id = headers.get("Mcp-Session-Id");
        const existing = id ? sessions.get(id) : undefined;
        if (id !== null && (!existing || existing.principal !== principal))
            return status(404);
        if (existing && version !== legacy)
            return status(400);
        if (method === "DELETE" && id) {
            remove(id);
            return status(204);
        }
        if (method !== "POST")
            return new Response(null, { status: 405, headers: { Allow: "POST, DELETE" } });
        if (headers.get("content-type")?.split(";")[0].trim() !== "application/json")
            return status(415);
        const accept = headers.get("accept") ?? "*/*";
        const sse = accept.includes("text/event-stream") && !accept.includes("application/json");
        if (!sse && !accept.includes("application/json") && !accept.includes("*/*"))
            return status(406);
        let input;
        try {
            input = await request.json();
        }
        catch {
            return Response.json(failure(null, new McpError(-32700, "parse_error")), { status: 400 });
        }
        const init = isJsonRpcRequest(input) && input.method === "initialize";
        if (version === stateless || requestVersion(input) !== undefined) {
            if (version !== stateless || requestVersion(input) !== stateless || id !== null)
                return status(400);
            if (isJsonRpcRequest(input)) {
                const params = object(input.params) ? input.params : {};
                const name = input.method === "tools/call" ? params.name :
                    input.method === "resources/read" ? params.uri : undefined;
                const schema = input.method === "tools/call" && typeof name === "string" && dispatcher.inputSchema(name);
                if (!matchingParams(headers, schema, params.arguments) || headers.get("Mcp-Method") !== input.method ||
                    headers.get("Mcp-Name") !== (typeof name === "string" ? headerValue(name) : null))
                    return Response.json(failure(input.id, new McpError(-32020, "header_mismatch")), { status: 400 });
            }
        }
        else if (init ? existing : !existing)
            return status(400);
        if (existing && sessions.get(id) !== existing)
            return status(404);
        existing?.timer.refresh();
        const state = existing?.state ?? (init ? new McpSession() : undefined);
        const signal = AbortSignal.any([lifetime.signal, request.signal]);
        const reply = await dispatcher.dispatch(input, state, principal, signal);
        if (signal.aborted)
            return status(503);
        if (!reply)
            return status(202);
        const responseHeaders = new Headers({ "MCP-Protocol-Version": version ?? legacy });
        if (init && state && !("error" in reply)) {
            const key = randomUUID();
            const timer = setTimeout(() => remove(key), idleMs);
            timer.unref();
            sessions.set(key, { principal, state, timer });
            responseHeaders.set("Mcp-Session-Id", key);
        }
        if (sse) {
            responseHeaders.set("Content-Type", "text/event-stream");
            return new Response("event: message\ndata: " + JSON.stringify(reply) + "\n\n", { headers: responseHeaders });
        }
        return Response.json(reply, { headers: responseHeaders });
    }
    const node = async (req, res) => {
        const controller = new AbortController();
        res.once("close", () => { if (!res.writableFinished)
            controller.abort(); });
        try {
            const headers = new Headers();
            for (const [key, value] of Object.entries(req.headers)) {
                if (value !== undefined)
                    headers.set(key, Array.isArray(value) ? value.join(", ") : value);
            }
            const init = { headers, method: req.method, signal: controller.signal, duplex: "half",
                body: req.method === "POST" ? Readable.toWeb(req) : undefined };
            const response = await handle(new Request("http://" + req.headers.host + req.url, init));
            res.writeHead(response.status, Object.fromEntries(response.headers));
            res.end(await response.text());
        }
        catch {
            if (!res.headersSent)
                res.writeHead(500);
            res.end();
        }
    };
    // Mount these routes in an authenticated Chord Http contribution. Chord
    // admits the caller, bounds the request body and cancels disconnected calls.
    function chord(identity) {
        const route = async (req, ctx) => {
            const principal = ctx.principal && identity(ctx.principal);
            if (!principal)
                return { kind: "error", status: 401 };
            const response = await handle(new Request(req.origin + req.path, {
                method: req.method, headers: req.headers, signal: ctx.abortSignal,
                body: req.method === "POST" ? JSON.stringify(await req.json()) : undefined,
            }), principal);
            const { status } = response;
            const headers = Object.fromEntries(response.headers);
            if (!response.body)
                return { kind: "error", status, headers, message: "" };
            if (status !== 200)
                return { kind: "json", status, headers, value: await response.json() };
            const body = new Uint8Array(await response.arrayBuffer());
            return { kind: "bytes", headers, mime: headers["content-type"], size: body.length,
                read: async (offset, length) => body.subarray(offset, offset + length) };
        };
        return { "POST /mcp": route, "GET /mcp": route, "DELETE /mcp": route };
    }
    return Object.assign((request, principal) => handle(request, principal), { node, chord, close() {
            lifetime.abort();
            for (const key of sessions.keys())
                remove(key);
        } });
}
//# sourceMappingURL=transports.js.map