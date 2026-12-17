# CLI, Interactive TUI & Headless CI (`src/cli/`)

Run via `rph` (package `bin`), `bun src/cli/index.ts`, or `node src/cli/index.ts`.

## Commands

| Command | Description |
|---|---|
| `rph serve [--data-dir DIR] [--host HOST] [--port PORT] [--worker-mode plugins\|prebuilt] [--print-json]` | Starts the daemon serving the standalone Web Chat (`GET /`), REST API (`/api/v2/*`), Streamable HTTP MCP (`/mcp`), and Chord WebSocket (`/chord`). |
| `rph tui [URL] [--session ID] [--data-dir DIR]` | Launches the interactive terminal UI built on `@earendil-works/chord/tui` (`BridgeTerminal`, `TerminalTheme`, `startTerminalRuntime`) over `rp-harness/client`. |
| `rph connect URL [--session ID]` | Connects `rph tui` to an existing remote or local daemon. |
| `rph run PROMPT [--url URL] [--data-dir DIR] [--session ID] [--json]` | One-shot run printing reply prose (or NDJSON with `--json`). |
| `rph exec --json [PROMPT \| --prompt TEXT] [--url URL] [--data-dir DIR] [--session ID] [--timeout-ms MS] [--auto-approve] [--faux TEXT...]` | Deterministic headless/CI runner emitting strict NDJSON (`RphExecEvent`) and typed exit codes. |
| `rph migrate DIR [--json]` | Discovers and indexes legacy `1.2.2` SQLite seats into `index.sqlite`. |
| `rph mcp-serve [--data-dir DIR] [--url URL]` | Runs the MCP stdio server. |
| `rph acp-serve [--data-dir DIR]` | Runs the ACP stdio server for Orca, Zed, JetBrains, and other ACP clients. |

## Headless NDJSON Events & Exit Codes (`rph exec --json`)

Events streamed one JSON line per event:
`session_started`, `delta`, `tool_start`, `tool_end`, `task_graph`, `approval_required`, `usage`, `done`, `error`.

Typed exit codes (`RPH_EXEC_EXIT`):
- **`0` (`DONE`):** Turn completed cleanly.
- **`2` (`PARKED`):** Parked waiting on a pending approval or user question.
- **`3` (`FAILED`):** Model, refusal, timeout, or runtime failure.

## Prebuilt Bundles (`bun run build`)

`bun run build` (`scripts/build.ts`) produces three self-contained files in `dist/`:
- `dist/rph-server.js` — Daemon entry (zero `esbuild`, Node builtin imports only; auto-detects sibling `dist/rph-worker.js` and `dist/rph-app.js`).
- `dist/rph-worker.js` — Detached session worker entry (zero `esbuild`).
- `dist/rph-app.js` — Minified browser ESM bundle for the Preact 11 standalone Web Chat SPA (zero `node:` builtins).
