# Connect a host, tool server or external agent

Use **Chord** for live session state, **MCP** for tools and resources, and **ACP** for an editor or an external agent that owns a conversation. The [CLI](cli-and-tui.md) exposes both stdio servers. The `rp-harness` package exports the managers, dispatchers and drivers for embedded use.

## Daemon and Chord

`createRphDaemon({ dataDir })` listens on loopback by default. Its `url` serves the web application at `/` and its `wsUrl` points to `/chord`. The default authenticator accepts local requests as the owner. When embedding, supply the host's `authenticator` for its access policy. With `listen: false`, the host can supply Chord links through `acceptLink`.

`connectRphDaemon({ url })` from `rp-harness/client` accepts an HTTP or WebSocket URL. A bare origin selects `/chord`. Supply the complete WebSocket path when a proxy mounts it elsewhere. For a custom transport, pass `openLink` instead.

The eight facets in `rp-harness/contracts` divide responsibilities as follows.

| Facet | Responsibility |
| --- | --- |
| `CatalogContract` | List and manage sessions, read idle state, project seat views and retry workers. |
| `ConfigContract` | Read settings, models, providers and guidance layers, and update settings. |
| `SessionContract` | Submit, steer, continue or abort a turn. Manage seats, channels, artifacts, branches and decisions. |
| `ConversationContract` | Watch one conversation's view and context inventory through `session.openChild(conversationId)`. |
| `RoomContract` | Post and page messages, update shared parts and manage members through `session.openRoom(roomId)`. |
| `HostToolsContract` | Supply tool definitions and invoke approved operations. |
| `HostModelsContract` | List model capabilities and resolve the connection for a call. |
| `HostGuidanceContract` | Select [guidance roots](migration.md#guidance-overrides) by session and scope. |

`submit` returns a receipt with `id` and `conversationId`. Pass the receipt's ID as `submissionId` to `abort` to withdraw just that queued input. To answer an approval, send the displayed `taskId`, `key` and `digest` with the decision. If it expires, read the current decision before answering again.

### HTTP routes

| Request | Result |
| --- | --- |
| `GET /api/v2/health` | Readiness, storage and vector status, worker mode and active worker count. |
| `GET /api/v2/sessions`, `POST /api/v2/sessions` | List sessions or create one. |
| `GET /api/v2/sessions/:id/multiplex?viewerSeatId=reader` | A filtered view for the named seat. Optional `channelId`, `beforeSeq` and `limit` narrow the result. |
| `GET /api/v2/sessions/:id/read` | Conversation history. Use `conversationId`, `limit` and entry bounds for paging. |
| `GET /api/v2/sessions/:id/{context,actors,rooms,compactions,usage}` | Choose one suffix to read that part of the session without starting a worker. |
| `POST /api/v2/sessions/:id/fork` | Create a branch. Send `{"mode":"cow","disposition":"rehearsal"}` for a rehearsal. |
| `POST /api/v2/sessions/:id/archive`, `DELETE /api/v2/sessions/:id` | Archive or delete a session. Live descendants prevent deletion. |
| `POST /api/v2/sessions/:id/retry` | Restart and ping the session worker. This is separate from retrying an individual seat. |

## Use tools from an MCP server

`McpClientManager` connects through Pi MCP over stdio, a host-provided pipe or Streamable HTTP. The host supplies OAuth storage for HTTP connections that need it.

1. Only the host owner should be able to enable a connection through `OwnerGate`. Loading a server definition leaves it disabled. After the owner approves the exact definition, `gate.enable(config)` returns its SHA-256 fingerprint. Changing the command, arguments, URL or other approved fields requires new approval.
2. Create `new McpClientManager(gate, [config], host)` and call `bindMcpManagerToRegistry(manager, registry)` with the session's Pi Durable registry. Keep the returned unsubscribe function. Binding alone starts no process.
3. Call `await manager.discover(config.name)` to connect and list the tools. The namespace is pending during discovery. Tools install with `deferred: true` so a seat can find them through tool search without loading every schema into its prompt.
4. When the server sends `notifications/tools/list_changed`, the manager refreshes the live registry. A call holding a stale tool definition fails. Resolve the current definition before trying again.
5. `gate.revoke(config.name, fingerprint)` cancels the matching connection and removes its tools. When the host closes, unsubscribe and `await manager.close()`.

The seat's tool allowlist still applies. The owner's approval to connect to a server and an approval for a particular tool operation are separate decisions.

## Serve tools over MCP

Run `rph mcp-serve` for newline-delimited JSON-RPC over stdio, or `rph mcp-serve --url URL` to attach it to a running catalog. For Streamable HTTP use the daemon's `/mcp` endpoint. Send JSON-RPC by `POST` with `Content-Type: application/json`. The server can return JSON or a single event-stream response. An authorized `GET` returns `405` because the server has no persistent event stream.

- **Session protocol 2025-11-25** uses `initialize` followed by `notifications/initialized`. Retain the returned `Mcp-Session-Id` and `MCP-Protocol-Version` on subsequent HTTP requests from the same principal. Use `DELETE /mcp` with those headers to close the session.
- **Stateless protocol 2026-07-28** carries the protocol version, client identity and capabilities in each request's `_meta`. Use the matching HTTP version and method headers and omit the session ID.

Use `tools/list` and `tools/call` for the tool catalog. `rph_bootstrap`, `rph_guidance`, `rph_resume` and `rph_approval_status` expose backend state. `rph_discover`, `rph_describe` and `rph_call` locate and invoke host actions. `rph_read` and `resources/read` resolve a revision-pinned `rph://` URI from `resources/list`.

Hosts can supply `mcp: { namespace, actions, backend }` to `createRphDaemon`. The registry validates action arguments against their schemas. The host handles authorization, cancellation and resource revisions. The default backend has an empty resource list.

## ACP in either direction

`rph acp-serve` accepts ACP clients over stdio. An editor can initialize the connection, create or load a session, submit a text prompt and cancel it. The server streams `session/update` notifications and sends `session/request_permission` when a tool needs a decision.

For the other direction, `AcpSeatDriver.mountSeat` runs an approved ACP v1 executable as an external seat on POSIX. `createAgyAcpConfig()` describes `agy acp`. The executable handles its own sign-in. The gate covers the executable and its configured MCP servers on both `session/new` and `session/load`.

- **Working directory.** Each mount starts in an empty `0700` jail directory. This isolates its starting directory. Operating-system permissions still govern filesystem access.
- **Seat tools.** Pass a dispatcher containing only the seat's actions. The child uses a stdio relay to a `0600` Unix socket. A random 256-bit bearer grants one MCP session. The relay receives it through its environment.
- **Path length.** The normal socket lives under `runDir`. If the path exceeds 103 bytes on macOS or 107 on Linux, the driver creates a private `0700` directory under `os.tmpdir()`. It uses `/tmp` only if the shortened path would still be too long.
- **Shutdown.** Close, abort and revocation stop the process group with `SIGTERM` and a two-second default grace period before `SIGKILL`. A separate watchdog detects parent EOF so abrupt host loss also reaps descendants and removes the socket, temporary socket directory and jail.

Completed prompts carry the ACP provider, timestamp and any reported model and effort. Connect `onFault` to `session.reportSeatFault` so a lost transport, expired login, quota error or process exit signals the affected [barriers](architecture.md#what-each-seat-can-see). After fixing the cause, use `retrySeat({ seatId })` to clear the seat's fault.
