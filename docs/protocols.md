# MCP & ACP Protocols (`src/protocols/`)

## 1. MCP Client (`src/protocols/mcp-client/`)

Built on `@earendil-works/pi-mcp` (`StdioTransport`, `StreamableHttpTransport`, OAuth 2.1 with injected `fetch` via Hook `M2`, and oversized-line discard recovery via Hook `M1`):

- **Owner Approval & Drift Gate (`OwnerGate`):** Every external MCP server definition is hashed with SHA-256; servers stay inactive until owner-enabled and automatically re-gate if their command, URL, or arguments drift.
- **Deferred Discovery:** Tools expose as `mcp__<server>__<tool>` through `tool_search` and `codemode` without flooding initial model context.

## 2. MCP Server (`src/protocols/mcp-server/`)

Supports MCP protocol revisions `2025-11-25` and `2026-07-28` over both:
- **Stdio:** `rph mcp-serve` (`createMcpStdioServer`)
- **Streamable HTTP:** Mounted automatically at `/mcp` (`POST`/`GET`/`DELETE`) on `createRphDaemon` via `createMcpHttpHandler(...).chord(...)`.

Exposes `rph_bootstrap`, `rph_guidance`, `rph_resume`, `rph_approval_status`, `rph_search`, `rph_call`, and revision-pinned `rph://` resources. Hosts (such as RPE) register domain actions directly through `createRphDaemon({ mcp: { namespace, actions } })` or `McpActionRegistry.registerDomainActions(namespace, actions)`.

## 3. ACP Client & Server (`src/protocols/acp-client/`, `src/protocols/acp-server/`)

- **ACP Client (`AcpClient` + `AcpPiBridge`):** Runs external ACP agents over JSON-RPC 2.0 stdio/NDJSON — including **unmodified `agy acp`** via `createAgyAcpConfig` (the external CLI owns its own sign-in/OAuth while `AcpPiBridge` maps `session/update` chunks into `pi.live`, commits completed replies into Pi Durable conversations, and routes permission prompts through canonical `ApprovalSignal`).
- **ACP Server (`rph acp-serve` / `createAcpServer`):** Exposes RPH sessions over ACP (`initialize`, `session/new`, `session/load`, `session/prompt`, `session/cancel`, `session/update`, `session/request_permission`) to ACP-compatible editors and orchestrators.
