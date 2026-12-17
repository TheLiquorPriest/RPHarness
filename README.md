# RPHarness

RPH (`2.1.1`, series **"Barad Eithel"**) is a standalone AI harness for creative writing, long-form fiction, and multi-agent roleplay built directly on **Pi** (`@earendil-works/pi-durable`, `@earendil-works/pi-ai`, `@earendil-works/pi-codemode`, `@earendil-works/pi-mcp`, `@earendil-works/pi-images`) and **Chord** (`@earendil-works/chord`). It runs natively on **Bun `1.4.5+`** and **Node `v22.23+`** with per-session worker isolation, a virtualized Preact 11 web chat UI kit, an interactive terminal UI (`rph tui`), headless NDJSON CI execution (`rph exec --json`), and full MCP + ACP client and server bridges.

Every word sent to a model lives in user-owned markdown and YAML files under `guidance/` (shipped, user, character, and chat layers). Code writes no prompt prose of its own.

## Quick Start

```sh
bun install --frozen-lockfile

# Start the standalone daemon + Web Chat Studio (serves http://127.0.0.1:<port>/ and ws /chord)
bun src/cli/index.ts serve --data-dir .rph --port 7892

# Launch the interactive terminal UI (connects to an existing daemon or starts a local one)
bun src/cli/index.ts tui --data-dir .rph

# Deterministic headless / CI execution with strict NDJSON output
bun src/cli/index.ts exec --json "Open the harbor ledger." --faux "Lanterns lit along the pier."

# Build zero-esbuild prebuilt deployment bundles into dist/ (rph-server.js, rph-worker.js, rph-app.js)
bun run build
```

## Highlights

- **Per-Session Worker Isolation (`src/daemon/`):** One Chord-supervised worker process per active session (`createWorkers` in plugin/dev mode or `PrebuiltWorkerSupervisor` over `dist/rph-server.js` + `dist/rph-worker.js` with zero runtime `esbuild`). `index.sqlite` serves `O(1)` session catalog queries while keeping `/api/v2/health` p99 `< 5 ms` under heavy commits, parallel forks, and worker `SIGKILL` recovery.
- **Unified Pi-Durable Session, Actor & Room Core (`src/core/`, `src/context/`):** Every agent, standing character, and subagent owns a private Pi `Conversation` with structural epistemic isolation, `say`/`listen` shared rooms & private knots, `O(1)` `asOf` forks, zoomable `window` (`ContextEdit` `let_go`/`bring_back`/`handoff`), pre-wake epistemic `excise()`, 4-state attachment fidelity (`required_read`, `required_outlined`, `reference`, `missing`), and enabled native `CompactionTask` framed purely by `guidance/.prompts/compaction.md`.
- **Calibrated Models & `D43` Refusal Fallback (`src/models/`):** Learned per-model token estimation (`Model.estimate`), credential isolation, and explicit separation of transient rate/quota limits from provider refusals with automatic fallback routing.
- **Tools, Codemode, Images & Signal Gates (`src/tools/`):** Layered file tools (`unreached` epistemic wall + CAS), `tool_search`, `codemode` on `pi-codemode`, bundled `pi-images` `ImageProcessor`, foreground & `{ background: true }` `delegate`, `beforeTool` `ApprovalSignal` bound to canonical argument digests, `ask_user` `QuestionSignal`, and declarative YAML workflow artifact obligations.
- **Framework-Agnostic Client & Preact 11 Virtualized Web Chat Kit (`rp-harness/client`, `rp-harness/ui`):** Portable zero-Node/zero-Preact `RphSessionClient` + `RphCatalogClient` over Chord + Pi `ConversationTranscript` (with zero-polling `ConversationContract` `openChild`), paired with a Preact `11.0.1` `O(visible)` virtualized Web Chat Kit (`mountRphChat`, `RphUiSlots`, divergent `440px` mobile/drawer & `>= 1024px` 3-pane desktop studio, full-screen drafting sheet, withdrawable Steer/Follow-up inbox pills, inline Approval/Question cards, and zoomable Context Drawer) mounted by default on `createRphDaemon`.
- **CLI, TUI (`@earendil-works/chord/tui`) & Headless CI (`src/cli/`):** `rph serve`, `rph tui`, `rph connect`, `rph run`, `rph exec --json` (typed exit codes `0` done, `2` parked decision, `3` failed), `rph migrate`, `rph mcp-serve`, and `rph acp-serve`.
- **MCP & ACP Client + Server (`src/protocols/`):** MCP `2025-11-25` & `2026-07-28` client (`pi-mcp`, OAuth 2.1, SHA-256 `OwnerGate` drift protection) and server (stdio + `/mcp` Streamable HTTP with pluggable host domain action registry), plus ACP client (supporting unmodified `agy acp`) and server (`rph acp-serve`).
- **Zero-Loss `1.2.2 -> 2.1.1` Forward Migration (`src/daemon/migrate/`):** Automatic pre-open `VACUUM INTO '<stem>.pre-2.1.sqlite'` safety backup and `< 10 ms` atomic `pi.generation` `v4 -> v3` sanitizer & legacy custom task drain.

## Layout

| Path | What it holds |
|---|---|
| `src/contracts/` | Frozen Chord contracts (`CatalogContract`, `SessionContract`, `ConversationContract`, `RoomContract`, `ConfigContract`) and shared client/UI/exec types (`rp-harness/contracts`). |
| `src/daemon/` | `createRphDaemon`, HTTP/WebSocket Chord host (`GET /`, `/assets/rph-app.js`, `/api/v2/*`, `/mcp`, `/chord`), `index.sqlite` catalog, dual worker supervisors, and `1.2.2 -> 2.1.1` SQLite migrator. |
| `src/core/` | Unified Pi-Durable session engine, per-actor conversations, `say`/`listen` rooms & private knots, and foreground/background delegation. |
| `src/context/` | Zoomable `window` (`ContextEdit` + `prompt-map`), pre-wake epistemic `excise()`, 4-state attachment fidelity, and guidance-driven `CompactionTask`. |
| `src/guidance/` | Four-layer (`shipped` / `user` / `character` / `chat`) YAML/markdown guidance resolver, template renderer, and debounced file watcher. |
| `src/models/` | `RphModels` credential isolation, learned `EstimateOptions` calibration, and `D43` refusal vs rate-limit fallback retry. |
| `src/tools/` | Layered file tools, `tool_search`, `codemode`, bundled `pi-images`, `delegate`, `say`/`listen`, `window`, `ApprovalSignal`/`QuestionSignal` gates, and YAML workflow artifacts. |
| `src/protocols/` | MCP client & stdio/HTTP server (with host domain action registry) and ACP client (incl. `agy acp`) & server. |
| `src/client/` | Portable browser/Bun/Node headless client SDK (`rp-harness/client`, `rp-harness/sdk`). |
| `src/ui/` | Preact `11.0.1` embeddable virtualized Web Chat UI Kit (`rp-harness/ui`) and standalone Writing Studio SPA. |
| `src/cli/` | `rph` command line, `BridgeTerminal` TUI (`@earendil-works/chord/tui`), and `rph exec --json` headless runner. |
| `guidance/` | Shipped tool descriptions (`.tools/*.md`), model prompts/notices (`.prompts/*.md`), and rule/hook examples. |
| `patches/` | Minimal upstreamable Pi hooks (`< 25 KB` hard cap, enforced by `scripts/check-limits.ts`). |

## Package Exports

```ts
import { createRphDaemon } from "rp-harness";
import { CatalogContract, SessionContract, ConversationContract } from "rp-harness/contracts";
import { connectRphDaemon } from "rp-harness/client"; // alias: "rp-harness/sdk"
import { mountRphChat, RphChat } from "rp-harness/ui";
```

## Docs

- [docs/architecture.md](docs/architecture.md): Daemon, Chord contracts, per-session worker isolation, Pi core, and zoomable context.
- [docs/ui-kit.md](docs/ui-kit.md): Headless client (`rp-harness/client`) and Preact 11 embeddable/standalone Web Chat UI Kit (`rp-harness/ui`).
- [docs/cli-and-tui.md](docs/cli-and-tui.md): `rph` CLI commands, `rph tui`, `rph exec --json` NDJSON contract, and prebuilt `dist/` bundles.
- [docs/protocols.md](docs/protocols.md): MCP client/server (stdio & `/mcp` Streamable HTTP), host action plug-ins, and ACP client/server.
- [docs/migration.md](docs/migration.md): Automatic `1.2.2 -> 2.1.1` SQLite carry-forward and `guidance/` layering.

## Develop & Verify

```sh
bun install --frozen-lockfile
bun run typecheck
bun run check:limits
bun run build
bun run test          # Full isolated-process Bun suite
bun run test:node     # Full Node v22.23+ suite
```

Requires **Bun `>= 1.4.5`** and/or **Node `>= 22.23.0`**.

## License

All rights reserved by TheLiquorPriest. Unmodified copies may be downloaded and used free of charge for personal, non-commercial use; commercial use, redistribution, and unauthorized derivative works are not permitted. See [LICENSE](LICENSE), [NOTICE](NOTICE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
