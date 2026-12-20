# RPHarness

`rp-harness` is a standalone durable multi-agent harness built directly on **Pi** (`@earendil-works/pi-durable`, `@earendil-works/pi-ai`, `@earendil-works/pi-codemode`, `@earendil-works/pi-mcp`, `@earendil-works/pi-images`, `@earendil-works/pi-schema`, `@earendil-works/pi-telemetry`), **`pi-multiplex`**, and **Chord** (`@earendil-works/chord`). It runs natively on **Bun `>= 1.4.5`** and **Node `>= 22.23.0`** as a compiled pure-ESM `./dist/**` package with lockstep Pi peer singletons, PostgreSQL MVCC storage (`PostgresStorage` + Zero-DBA portable PostgreSQL 17 with SHA-256-verified `pgvector >= 0.8`), a `< 5 ms` zero-worker Read Plane, a virtualized Preact 11 web studio UI kit (`rp-harness/ui`), an interactive terminal UI (`rph tui`), headless NDJSON execution (`rph exec --json`), and full MCP + ACP bridges.

Every word sent to a model lives in user-owned Markdown and YAML files under `guidance/` (`shipped`, `global`, `workspace`, and `session` layers, plus arbitrary host-supplied named `roots`). Code writes no prompt prose of its own.

## Quick Start

```sh
bun install --frozen-lockfile
bun run build

# Start the standalone daemon + Web Studio (serves http://127.0.0.1:<port>/ and ws /chord)
node dist/cli/index.js serve --data-dir .rph --port 7892

# Launch the interactive terminal UI (connects to a running daemon or starts a local one)
node dist/cli/index.js tui --data-dir .rph

# Deterministic headless / CI execution with strict NDJSON output
node dist/cli/index.js exec --json "Summarize the active brief." --faux "Summary ready."
```

## Highlights

- **Multiplexed Multi-Seat Rooms & `O(1)` CoW Branching (`pi-multiplex`, `src/multiplex/`):** Symmetric seats (`pi_agent`, `human`, `external`), declarative capability membranes with zero existence-oracle leakage, concurrent typed channel archetypes (`public`, `private`, `backstage`, `ruling`), durable check-before-park barriers (`any` / `all` / `quorum`), named stage queues, collaborative multi-part CAS artifacts (`upsertPart`, `editPart`, `releaseThrough`, `signOff`, `lock`, `amend`), `< 5 ms` zero-copy CoW rehearsal forks (`promoteArtifacts`, `discardBranch`), and `< 5 ms` zero-worker seat-scoped projections (`readMultiplexView` & `GET /api/v2/sessions/:id/multiplex`).
- **PostgreSQL MVCC Storage & Zero-DBA Portable PG 17 + `pgvector >= 0.8` (`src/storage/postgres/`, `src/daemon/postgres/`):** Full `PostgresStorage` implementation verified by the 32-case Pi Durable storage conformance suite, zero file locks across per-session worker processes, automatic portable PostgreSQL 17 bootstrap with SHA-256-verified `pgvector >= 0.8` companion archive installation, savepoint-safe non-fatal `probePgVector`, and read-only legacy SQLite-to-PostgreSQL import (`rph migrate`).
- **Per-Session Worker Isolation & Compiled Pure-ESM ABI (`src/daemon/`, `dist/`):** One Chord-supervised worker process per active session over detached V8 IPC (`dist/workers/rph-worker.js`, zero runtime `esbuild`). All 7 package entrypoints compile to pure-ESM `.js` + `.d.ts` under `dist/` alongside bundled worker and WASM assets (`codemode-worker.js` + `quickjs.wasm`, `pi-images-worker.js` + `photon_rs_bg.wasm`, `workers/re2.wasm`, `ui/re2.wasm`, `rph-app.js`) so Node `v22.23+` consumers import directly from `node_modules` with shared Pi peer singletons.
- **4-Zone KV-Cache Prompt Compiler & Full-Ancestry Zoomable Context (`src/prompts/zones/`, `src/context/`):** Deterministic volatility-ordered `Zone 0..3` prompt compilation with provider cache breakpoints and prefix-hash diagnostics, full-ancestry `> 50`-entry `window` (`let_go`, `bring_back`, `handoff`) over Pi `ContextEdit`, pre-wake `excise()`, 4-state attachment fidelity, and guidance-driven `CompactionTask`.
- **Multimodal Pi AI, Refusal Fallback & Telemetry Spine (`src/models/`, `src/tools/images/`, `src/telemetry/`):** `embed`, `classify`, and `generateImages` alongside calibrated streaming, compile-time `Model<Api>` field exhaustiveness, step OAuth credential isolation, explicit separation of provider refusals from rate limits with durable redacted `RefusalReceiptDoc` fallback, pre-admission image fitting via `createRphFitImagesExtension`, per-seat `AgentDoc.thinkingLevel` clamping and `AgentDoc.tools` allowlists, and 7 standardized redacted `@earendil-works/pi-telemetry` spans.
- **Replay-Safe QuickJS Codemode & Signal Gates (`src/tools/`):** Deterministic step-journaled crash-replay (`CodemodeRunDoc`, `CodemodeJournalDoc`, `CodemodeStoreDoc`) over `codemode-worker.js` + `quickjs.wasm`, layered file tools with CAS and visibility walls, `tool_search`, foreground & background `delegate`, canonical-digest `ApprovalSignal` gates, `ask_user` `QuestionSignal`, and workflow artifact obligations synchronized with `pi-multiplex`.
- **Bi-Directional MCP & Hardened ACP Bridges (`src/protocols/`):** Live `McpClientManager` binding into the Pi Durable `Registry` (`deferred: true`, `notifications/tools/list_changed`, immediate uninstall on `OwnerGate` revoke), stdio and `/mcp` Streamable HTTP MCP server with pluggable host domain actions, and a hardened POSIX `AcpSeatDriver` (`0700` empty capability-jail `cwd`, `0600` Unix-socket ephemeral MCP bridge with 256-bit constant-time bearer auth, zero localhost TCP, `SIGTERM -> 2s -> SIGKILL` process-group reaping, parent-EOF watchdog, and typed seat faults).
- **Embeddable Preact 11 UI Kit & Interactive TUI (`rp-harness/ui`, `rp-harness/client`, `src/cli/tui/`):** Portable zero-Node headless client SDK (`connectRphDaemon`, `createReadPlaneSessionClient`) paired with an `O(visible)` virtualized Preact 11 web studio supporting all 7 `RphUiSlots`, `mode="assistant" | "actor" | "studio"`, 1-click `View as: <Seat>` live membrane switching, rehearsal branch controls, `54px` mobile chrome + slide-over drawers, and `rph tui` (`/seat`, `/room`, `/fork`, `/context`, `/thinking`).

## Layout

| Path | What it holds |
|---|---|
| `src/contracts/` | Concrete `@earendil-works/pi-schema` Chord contracts (`CatalogContract`, `SessionContract`, `ConversationContract`, `RoomContract`, `ConfigContract`, `Host*`) and shared client/UI/exec types (`rp-harness/contracts`). |
| `src/multiplex/` | `pi-multiplex` session adapter, PostgreSQL CoW lineage resolver, CAS artifact synchronization, and zero-worker read-plane projections. |
| `src/storage/postgres/` | PostgreSQL MVCC `Storage` implementation (`PostgresStorage`) for `@earendil-works/pi-durable`. |
| `src/daemon/` | `createRphDaemon`, HTTP/WebSocket Chord host (`/`, `/assets/rph-app.js`, `/api/v2/*`, `/mcp`, `/chord`), Zero-DBA portable PG 17 + `pgvector >= 0.8` manager, Read Plane, detached V8-IPC worker supervisor, and read-only SQLite importer. |
| `src/core/` | Unified Pi Durable session engine, per-seat conversations, room routing, and foreground/background delegation. |
| `src/prompts/` | 4-Zone KV-cache prompt compiler (`Zone 0..3`) and prefix-hash breakdown diagnostics. |
| `src/context/` | Full-ancestry zoomable `window` (`ContextEdit` + `prompt-map`), pre-wake `excise()`, 4-state attachment fidelity, and guidance-driven `CompactionTask`. |
| `src/guidance/` | Four-layer (`shipped` / `global` / `workspace` / `session` + host `roots`) Markdown/YAML guidance resolver, template renderer, and file watcher. |
| `src/models/` | `RphModels` credential isolation, step OAuth, multimodal dispatch, learned token calibration, and refusal vs rate-limit fallback receipts. |
| `src/telemetry/` | Standardized redacted `@earendil-works/pi-telemetry` span spine. |
| `src/tools/` | Layered file tools, `tool_search` + seat allowlist guards, replay-safe QuickJS `codemode`, bundled `pi-images`, `delegate`, `say`/`listen`, `window`, approval/question signal gates, and workflow artifacts. |
| `src/protocols/` | Live `McpClientManager` registry bridge, MCP stdio/HTTP server, hardened POSIX `AcpSeatDriver`, and ACP server. |
| `src/client/` | Portable browser/Bun/Node headless client SDK (`rp-harness/client`, `rp-harness/sdk`). |
| `src/ui/` | Preact `11.0.1` embeddable virtualized Web Chat UI Kit (`rp-harness/ui`) and standalone Studio SPA. |
| `src/cli/` | `rph` command line, `BridgeTerminal` TUI, and `rph exec --json` headless runner. |
| `guidance/` | Shipped tool descriptions (`.tools/*.md`), model prompts/notices (`.prompts/*.md`), and rule/hook examples. |
| `patches/` | Minimal upstreamable Pi hooks (`< 25 KB` total cap, enforced by `scripts/check-limits.ts`). |
| `dist/` | Compiled pure-ESM library outputs (`.js` + `.d.ts`), bundled workers, WASM assets, and browser SPA. |

## Package Exports

```ts
import { createRphDaemon } from "rp-harness";
import { CatalogContract, SessionContract, ConversationContract } from "rp-harness/contracts";
import { SHIPPED_GUIDANCE, mergedConfig, compileLinearRegex, replaceLinearRegex } from "rp-harness/helpers";
import { createMcpHttpHandler } from "rp-harness/mcp";
import { connectRphDaemon, createReadPlaneSessionClient } from "rp-harness/client"; // alias: "rp-harness/sdk"
import { mountRphChat, RphChat } from "rp-harness/ui";
```

## Docs

- [docs/architecture.md](docs/architecture.md): Daemon, Chord contracts, `pi-multiplex`, PostgreSQL storage, per-session worker isolation, 4-zone prompt compilation, and zoomable context.
- [docs/ui-kit.md](docs/ui-kit.md): Headless client (`rp-harness/client`) and Preact 11 embeddable/standalone Web Studio UI Kit (`rp-harness/ui`, `RphUiSlots`, `mode="assistant"|"actor"|"studio"`).
- [docs/cli-and-tui.md](docs/cli-and-tui.md): `rph` CLI commands, `rph tui` (`/seat`, `/room`, `/fork`, `/context`, `/thinking`), `rph exec --json` NDJSON contract, and pure-ESM `dist/` artifacts.
- [docs/protocols.md](docs/protocols.md): Live MCP client registry bridge, MCP stdio/HTTP server, host domain actions, and hardened POSIX `AcpSeatDriver` / ACP server.
- [docs/migration.md](docs/migration.md): Read-only legacy SQLite-to-PostgreSQL import (`rph migrate`) and domain-neutral `guidance/` layering.

## Develop & Verify

```sh
bun install --frozen-lockfile
bun run build
bun run typecheck
bun run check:limits
bun run test          # Full isolated-process Bun suite (45 files)
bun run test:node     # Full Node v22.23+ suite (45 files)
```

Requires **Bun `>= 1.4.5`** and/or **Node `>= 22.23.0`**.

## License

MIT License — see [LICENSE](LICENSE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
