# Changelog

What each published build of RPH added, changed and mended, newest first, in the terms of a host that embeds it and of the people who play on that host. A build's number is `A.B.C.D.aa`: series, release, build and patch. Each entry says what a host must do to take the build.

## 2.1.1.12.01 "Nobottle" (alpha), 19 Dec 2026

**Changed**

- Indexed legacy SQLite seat documents from lightweight headers without loading `documents.record` payloads up front, skipped unowned `rph.read-index` cache rows without parsing them, streamed selected partition documents in `<= 250`-row / `<= 4 MiB` pages, and batched `document_revisions` replay (`readLegacyDocs`) in `<= 200`-document chunks across seat keys, document routing, and partition imports.

**Mended**

- Sealed `0`-conversation and unmatched shared `rph.sqlite` seats cleanly during `index.sqlite` migration so both seat and index completion receipts record without `missing_partition_target` errors and warm restarts skip re-import in milliseconds.
- Imported catalog-registered `.sqlite` sessions located outside the harness data directory (such as direct upgrades from earlier hosts) on `migrateLegacy()` with per-session completion receipts checked in a single query.

**For a host**

- Pin `rp-harness` to tag `v2.1.1.12.01-alpha` (`2.1.1.12.01`); no host API or settings changes from `2.1.1.12.00`.

## 2.1.1.12.00 "Nobottle" (alpha), 19 Dec 2026

**Mended**

- Corrected the `2.1.1.11.00` changelog heading to match the canonical build name (`"Needlehole"`) in `names.json` so downstream host offline build-identity verification parses `CHANGELOG.md` cleanly.

**For a host**

- Pin `rp-harness` to tag `v2.1.1.12.00-alpha` (`2.1.1.12.00`); no code or API changes from `2.1.1.11.00`.

## 2.1.1.11.00 "Needlehole" (alpha), 19 Dec 2026

**Changed**

- Replaced whole-database in-memory SQLite seat loading in the PostgreSQL migrator with bounded-memory SQL-paged streaming (`<= 250` rows and `<= 4 MiB` UTF-8 bytes per batch across entries, tasks, submissions, and document revisions, plus single-step delta replay in `readLegacyDoc`), keeping multi-gigabyte `rph.sqlite` imports well within tight service memory limits.

**Mended**

- Isolated `scope_kind = "session"` documents when partitioning shared multi-session SQLite files into PostgreSQL so `rph.key` maps and unrelated sibling session documents (`rph.said`, `rph.helper-outcome`, `rph.inbox`, `rph.standing`, `rph.stretch`, `rph.shared.head`, and room documents) never duplicate into every session partition.
- Tracked per-seat import completion receipts in `migrateSqliteTreeToPostgres` and skipped catalog upserts and index sealing when an existing seat database fails to open or import, so transient errors never permanently seal empty sessions and remain cleanly retryable on restart.

**For a host**

- Pin `rp-harness` to tag `v2.1.1.11.00-alpha` (`2.1.1.11.00`); no host API changes from `2.1.1.10.00`.

## 2.1.1.10.00 "Overhill" (alpha), 19 Dec 2026

**Added**

- Added native `PostgresStorage` on `porsager/postgres` as the default Pi Durable storage backend (32/32 Pi Durable storage conformance tests passing on Bun and Node with zero Pi patches), isolating every session by `session_id` under MVCC row locks and removing cross-session lock and actor contention.
- Added zero-DBA PostgreSQL cluster management (`<dataDir>/pg` local cluster lifecycle with `DATABASE_URL` server-mode support), PostgreSQL-backed `SessionCatalog`, and a `< 5 ms` Worker-Free Read Plane (`readConversation`, `readContextWindow`, `readStandingSummary`, `readRooms`, `readApprovals`, `readQuestions`) so passive browsing and inspection never spawn `SessionWorker` processes.
- Added an idempotent, non-destructive one-way SQLite-to-PostgreSQL migrator (`migrateLegacy`) that imports legacy SQLite catalogs and session databases into PostgreSQL while leaving original SQLite files untouched.
- Added native Pi `openai-compatible` Chat Completions provider registration (`openAICompletionsApi`) in `src/models/index.ts` and `host-bridge.ts` dispatch so OpenAI-compatible Chat Completions endpoints run natively without being rewritten to the OpenAI Responses API.
- Added `mode="assistant" | "actor" | "studio"` feature gating, Read-Plane passive conversation opening (`useConversationRead`), non-blocking `<Library />` error recovery, collapsible streaming and persisted Thinking blocks, `Display Name · Connection · Model · Effort · MM/DD/YYYY, h:mm AM/PM` provenance headers (`rph.provenance`), paired human-readable tool step cards, enriched full-window `ContextDrawer` with per-item drop/restore and fresh-window controls, and `rph tui` parity across `rp-harness/ui` and the CLI.

**Mended**

- Wired headless assistant provenance recording into the session-runtime turn lifecycle across root, child-actor, and background conversations (without backfilling inherited entries on forks), and paired completed tool calls with their results in `rph tui` so settled calls print `Completed` rather than `Interrupted`.
- Fixed Read-Plane pending approval and question document reads to query hyphenated document kinds (`rph.pending-approvals`, `rph.pending-questions`) and `.byTask`, and added PID-reuse checks to stale postmaster cleanup.

**For a host**

- Pin `rp-harness` to tag `v2.1.1.10.00-alpha` (`2.1.1.10.00`), supply a PostgreSQL `databaseUrl` (or let the managed local cluster start automatically), use `host.daemon.readPlane` for worker-free passive reads, and pass `mode="assistant" | "actor" | "studio"`, `speakerName`, and `models` into `rp-harness/ui` desks.

## 2.1.1.9.00 "Woodhall" (alpha), 18 Dec 2026

**Added**

- Added `requiresApproval?: boolean` and `approvalPreview` metadata on `HostToolSpec`, plus `approved?: boolean` on `HostToolCall` (`rp-harness/contracts`), wiring confirm-lane host tools natively into Pi Durable's `createApprovalGateExtension` (`ApprovalSignal` and `PendingApprovals`) so approvals park durably across worker restarts.
- Added SQLite `WHERE` scope filtering (`chat`, `chatNone`, `user`, `keyPrefix`) to `SessionCatalog.listSessions` and `CatalogContract.listSessions` so chat-scoped queries never truncate older Assistant or standing sessions behind newer job sessions.
- Exported `formatChordError` so hosts format structured Chord failure objects cleanly without lossy `"[object Object]"` log output.

**Mended**

- Eliminated `env.RPH_START` from prebuilt worker spawning (`prebuilt-supervisor.ts`, `prebuilt-worker-entry.ts`), delivering `Start` payloads (`hostTools` and `hostModels`) over V8 IPC so hosts with large tool catalogs never hit Linux's `128 KiB` `MAX_ARG_STRLEN` (`E2BIG`) limit, and attached the Chord IPC handshake before heavy SQLite hydration.
- Multiplexed multiple sessions sharing the same canonical `realpath(dbPath)` inside one worker process (`busyTimeoutMs: 30_000`) with conversation-safe legacy binding (`SessionBindings.byConversation`), eliminating `processLock` / `SQLITE_BUSY` collisions and `actor_mismatch` failures on consolidated carried-forward databases while isolating `PendingApprovals` and `PendingQuestions` per owning session (including child actor/fork conversations across restarts).
- Preserved explicit non-root WebSocket pathnames (such as `/api/v1/rph/chord-ws`) in `connectRphDaemon({ url })` instead of unconditionally appending `/chord`, and passed `core.models` directly to `createListWindow`.

**For a host**

- Pin `rp-harness` to tag `v2.1.1.9.00-alpha` (`2.1.1.9.00`), connect browser clients to an `/api/v1/*` Chord WebSocket path, pass `scope` directly to `SessionCatalog.listSessions`, and mark confirm-lane host tools with `requiresApproval: true` so approvals run natively on Pi Durable `ApprovalSignal`.

## 2.1.1.8.00 "Budgeford" (alpha), 18 Dec 2026

**Mended**

- Added ordered root layering to `guidanceText(...roots)` (`src/tools/files/guidance-text.ts`) and wired `[chat, world, user, shipped, resolveShippedGuidanceDir()]` in `session-runtime.ts`, so host-shipped tool guides (`.tools/<name>.guide.md`) and user/world/chat overrides resolve ahead of the harness defaults.
- Aligned `tool_search` (`src/tools/files/search.ts`) with `guidance/.tools/tool_search.md`: supports `guide`, `words`, and `query`, resolves `.tools/<name>.guide.md` guides (both explicit `{ guide }` and `<name> guide` queries), and searches both active callable tools and deferred tools (returning `control.addTools` only for matched deferred tools).
- Surfaced nested tool `output` error text in `codemode` (`src/tools/codemode/extension.ts`) when a nested tool returns `isError: true` without structured output, replacing the generic no-reason error.

**For a host**

- Pin `rp-harness` to tag `v2.1.1.8.00-alpha` (`2.1.1.8.00`) so agents can read host-shipped `.tools/*.guide.md` guides via `tool_search`, find active and deferred tools by name or words, and see exact error guidance from nested `codemode` calls.

## 2.1.1.7.00 "Whitfurrows" (alpha), 18 Dec 2026

**Mended**

- Enriched `window({})` / `window({ action: "list" })` entries in `session-runtime.ts` with self-describing fields (`entryId`, `name`, `kind`, `role`, `tool`, `state: "carried" | "let_go"`, `inContext`, `tokens`, and a 1-line `preview`) while filtering out `pi.system`, `rph.window`, `rph.excise`, and non-model meta-entries per `guidance/.tools/window.md`.
- Made `window({ action: "bring_back" })` partition requested IDs into `restored` vs `alreadyCarried` and skip no-op `windowOp` commits so calling `bring_back` on entries already in context returns `{ action: "bring_back", restored: [], alreadyCarried }` cleanly without `entry_retracted` errors.

**For a host**

- Pin `rp-harness` to tag `v2.1.1.7.00-alpha` (`2.1.1.7.00`) so standing agents calling `window({})` immediately recognize already-carried entries and avoid redundant `bring_back` loops.

## 2.1.1.6.00 "Frogmorton" (alpha), 18 Dec 2026

**Mended**

- Aligned the `window` tool (`src/tools/window/tools.ts`, `src/daemon/workers/session-runtime.ts`) with `guidance/.tools/window.md`: `window({})` and `window({ action: "list" })` return the conversation's live context inventory (`entries`, `tokens`, `capacity`) and visible shared rooms (`rooms`), `window({ open })` / `window({ name })` inspect visible shared rooms (or `{ name, exists: false }` when not yet created), and `let_go`, `bring_back`, `handoff`, `close`, and `lock` shorthands work without triggering `action_missing`.

**For a host**

- Pin `rp-harness` to tag `v2.1.1.6.00-alpha` (`2.1.1.6.00`) so standing agents inspecting their window or shared rooms via `window({})` or `window({ open })` receive live inventory and room snapshots directly.

## 2.1.1.5.00 "Stock" (alpha), 18 Dec 2026

**Added**

- Added optional `deferred?: boolean` on `HostToolSpec` (`rp-harness/contracts`) and forwarded it in `createHostToolsExtension` so host-registered reachable tools stay out of Call #1 schemas and load on demand via `tool_search`.
- Added layer-prefixed `unreached` rules (`"chat:..."`, `"world:..."`, `"user:..."`, `"shipped:..."`) and optional `allowedTopDirs` on `FileOptions` and `HostGuidanceRoots` so nested host layers can structurally hide sibling chat folders and restrict traversal per layer.

**Mended**

- Fixed nested-root `locate` and `walk` in `createLayeredFileTools` (`src/tools/files/layered.ts`) so inner child layers (such as `chat` under `world` under `user`) can read, walk, and `file_write` inside their own roots while outer parent layers skip and reject deeper peer roots and identical roots remain rejected.

**For a host**

- Pin `rp-harness` to tag `v2.1.1.5.00-alpha` (`2.1.1.5.00`), set `allowedTopDirs` and layer-prefixed `unreached` rules on `hostGuidance.roots` for nested directory trees, and mark non-held reachable host tools with `deferred: true` (plus `namespace`) so Call #1 schemas stay lean and `tool_search` discovers them on demand.

## 2.1.1.4.00 "Michel Delving" (alpha), 18 Dec 2026

**Added**

- Extended `HostModelResolved` and `HostModelsContract` (`rp-harness/contracts`) with `HostModelInfo` metadata (`targetProvider`, `name`, `connectionName`, `api`, `baseUrl`, `contextWindow`, `maxTokens`, `supportsImages`, `reasoning`, `cost`, `thinkingLevel`) plus `listModels` and `defaultModel` RPCs, and exposed `ConfigContract.listModels` through `CatalogClient.listModels` and `SessionClient.listModels`.
- Added configured-model selection to `ModelPicker` in `rp-harness/ui` (`Composer.tsx`) populated from `ConfigContract.listModels` (labeled by connection/provider name and model ID) while keeping manual Provider and Model ID inputs for custom models.

**Mended**

- Hydrated host-configured connection models into worker `models` before `Harness.open` and dynamically on `ensureActor`, `configure`, `submit`, `continueRun`, and `compact`, remapping connection UUIDs and `openai-compatible` aliases to their target Pi provider during `stream`/`streamSimple` while keeping `apiKey` and `headers` strictly live over IPC.
- Resolved per-session `defaultModel` (and optional `thinkingLevel`) in `createRphDaemon` worker startup when no static daemon model is pinned so new Assistant and standing actor sessions boot with the host's configured connection and model instead of `undefined`.

**For a host**

- Pin `rp-harness` to tag `v2.1.1.4.00-alpha` (`2.1.1.4.00`), and implement optional `listModels` and `defaultModel` on `hostModels` alongside `targetProvider` and model limits on `resolve` so connection UUIDs, unlisted custom models, and `openai-compatible` endpoints hydrate and stream cleanly across story, job, and Assistant sessions.

## 2.1.1.3.00 "Bucklebury" (alpha), 18 Dec 2026

**Mended**

- Resolved stamped relative `RPH_GUIDANCE_DIR` paths against `import.meta.url` instead of `process.cwd()` in `SHIPPED_GUIDANCE` (`rp-harness/helpers`), `resolveShippedGuidanceDir`, and `guidanceText`, and added `../guidance-harness`, `./guidance-harness`, `../guidance`, and `./guidance` module-relative fallbacks so bundled apps and `workers/rph-worker.js` start cleanly from any working directory.
- Wired `createBundledPiImages` to resolve `RPH_IMAGES_WORKER` / sibling `pi-images-worker.js` and `RPH_IMAGES_WASM` / sibling `pi-images.wasm` relative to `import.meta.url` so bundled workers prepare images without `node_modules`.

**For a host**

- Pin `rp-harness` to tag `v2.1.1.3.00-alpha` (`2.1.1.3.00`), and bundle `node_modules/rp-harness/src/tools/images/worker.ts` as `workers/pi-images-worker.js` alongside `workers/pi-images.wasm`.

## 2.1.1.2.00 "Tuckborough" (alpha), 18 Dec 2026

**Added**

- Host-embedding Chord IPC facets (`HostToolsContract`, `HostModelsContract`, `HostGuidanceContract`) bridging host-owned domain tools (callable directly and inside `codemode`, storing returned `{ receipt }` on durable Pi entries), live per-call provider credentials, and per-session 4-layer guidance roots between `createRphDaemon` and isolated `rph-worker.js` workers in both `plugins` and `prebuilt` modes.
- Custom `Link` transport seam (`daemon.acceptLink(link, principal)`, pluggable `authenticator`, `daemon.handleMcp`, `daemon.stopSession`, and `connectRphDaemon({ url?, openLink?, subprotocols? })`) so embedded hosts run `rp-harness/client` and `rp-harness/ui` identically over authenticated WebSockets or relayed message pipes.
- Pure zero-Pi host utility and protocol entries (`rp-harness/helpers` for settings, templates, definitions, and host disk operations; `rp-harness/mcp` for JSON-RPC 2.0 MCP types and parsing), plus release provenance (`buildIdentity` in `rp-harness/contracts`, `"2.1": "Melian"` and `"2.1.1": "Barad Eithel"` in `names.json`).
- Multi-actor story and room RPCs on `SessionContract` and `RoomContract`: `ensureActor` (name, standing, system prompt, model), `fork` with `rebindActorId`, branch-aware `excise`, dual private whisper knot syntax (`play/<stage>/<a>+<b>` and `play/<a>/<b>`), actor-scoped `listRoomsForActor` / `listMessages` / `updatePart`, native `window` room creation (`make` / `members`) and `window_write` backed by `RoomEngine`, and bounded `setWorkflow` / `listArtifacts` / `readArtifact` / `mutateArtifact` RPCs.
- Public legacy carry-forward readers (`prepareLegacySeat`, `openLegacyReader`, `readLegacyDoc`), provider catalog re-exports (`builtinProviders`, `getSupportedThinkingLevels`), bundled `RPH_CODEMODE_WORKER` / `RPH_CODEMODE_WASM` prebuilt worker asset resolution, and `BACKGROUND_CONTEXT` / `lifetime` host lifecycle exports.

**Changed**

- Aligned pure `FilesPort` and supporting host contract types in `rp-harness/contracts` with mounted layered host trees, allowed `identity.md` and `system-prompt.md` fallbacks alongside `PROMPT.md`, and buffered concurrent actor-routed faux response factories so parallel scripted actors never starve the response queue.

**For a host**

- Pin `rp-harness` to tag `v2.1.1.2.00-alpha` (`2.1.1.2.00`), embed `createRphDaemon` with `workerMode: "prebuilt"` pointing at your bundled `rph-worker.js` (and sibling `codemode-worker.js` / `quickjs.wasm`), and register domain tools, live model resolvers, and 4-layer guidance roots through `hostTools`, `hostModels`, and `hostGuidance`.
- Import shared host types and provenance from `rp-harness/contracts`, pure host utilities from `rp-harness/helpers`, and MCP protocol helpers from `rp-harness/mcp`.

## 2.1.1.1.00 "Bywater" (alpha), 17 Dec 2026

**Added**

- Standalone `RPH 2.1.1` daemon (`createRphDaemon` / `rph serve`) built on Chord and Pi Durable with per-session worker isolation (`plugins` mode via `createWorkers` and zero-`esbuild` `prebuilt` mode via `bun run build` emitting `dist/rph-server.js`, `dist/rph-worker.js`, and `dist/rph-app.js`), `index.sqlite` `O(1)` session catalog, and automatic `1.2.2 -> 2.1.1` pre-open `VACUUM INTO` backup + `pi.generation` `v4 -> v3` SQLite forward migration.
- Unified Pi-Durable session, actor, and shared-room core (`src/core/`, `src/context/`, `src/guidance/`, `src/models/`): private per-actor conversations with structural epistemic walls, `say`/`listen` rooms and private knots, `O(1)` `asOf` forks, zoomable `window` (`ContextEdit` `let_go`/`bring_back`/`handoff`) + pre-wake `excise()`, 4-state attachment fidelity (`required_read`, `required_outlined`, `reference`, `missing`), guidance-framed native `CompactionTask`, learned `Model.estimate` calibration, and `D43` refusal fallback routing.
- Tool suite (`src/tools/`): layered file tools (`unreached` wall + CAS), `tool_search`, `codemode` on `pi-codemode`, bundled `pi-images` `ImageProcessor`, foreground and `{ background: true }` `delegate`, canonical `ApprovalSignal` & `QuestionSignal` gates, and declarative YAML workflow artifact obligations.
- Framework-agnostic headless client (`rp-harness/client`, `rp-harness/sdk`) with zero-polling `ConversationContract` `openChild(conversationId)` and embeddable Preact `11.0.1` virtualized Web Chat UI Kit (`rp-harness/ui`: `mountRphChat`, `O(visible)` virtualized transcript, 100 ms `pi.live` streaming, sticky `"Jump to latest"`, collapsible subagent `TaskGraph`, writer-grade composer with full-screen drafting sheet and withdrawable Steer/Follow-up inbox pills, inline multi-decision Approval/Question cards, zoomable Context Drawer, and divergent `440px` mobile/drawer + `>= 1024px` 3-pane desktop studio) served directly at `GET /` on default daemon startup.
- `rph` CLI (`serve`, `tui` & `connect` on `@earendil-works/chord/tui`, `run`, `exec --json` deterministic NDJSON + `--faux` with exit codes `0`/`2`/`3`, `migrate`, `mcp-serve`, `acp-serve`).
- Full MCP client (`pi-mcp`, OAuth 2.1, SHA-256 `OwnerGate` drift gate) and MCP server (`2025-11-25` & `2026-07-28` over stdio and `/mcp` Streamable HTTP with pluggable host domain action registry), plus ACP client (including unmodified `agy acp`) and ACP server (`rph acp-serve`).

**Changed**

- Burned `patches/` down by `93.9%` (`401,202 B -> 24,633 B`, `< 25 KB` hard cap enforced by `bun run check:limits`) to only 7 minimal upstreamable Pi hooks (`D1a`, `D2`, `C1`, `A1`, `A2`, `M1`, `M2`), and removed legacy `1.2.2` silos and shims (~282,000 lines deleted across retired `src/` and `test/` modules; all remaining `src/` files `<= 800 LOC`).

**For a host**

- Import the new standalone `2.1.1` package subpaths: `.` (`createRphDaemon`, core/tools/protocols), `./contracts` (`CatalogContract`, `SessionContract`, `ConversationContract`, `RoomContract`, `ConfigContract`), `./client` / `./sdk` (`connectRphDaemon`), and `./ui` (`mountRphChat`, `RphUiSlots`).
- Retired `1.2.2` exports (`./contract`, `./helpers`, `./pi`, `./hosts/folder`, `./testing/rig`, `./testing/kit`, and `rph-folder`) are removed on `2.1.1`; `release/1.2.2` remains frozen for legacy hosts.
- Prebuilt hosts run `bun run build` and ship `dist/rph-server.js`, `dist/rph-worker.js`, and `dist/rph-app.js` together with `guidance/` (zero runtime `esbuild`).

## 1.2.2.5.06 "Stock" (alpha), 17 Dec 2026

**Mended**

- Starting several helpers together in a long conversation no longer reads the entire conversation for each helper. A change in the size of a window item saves just the size change. Earlier windows still open.
- When a session list needs rebuilding, the work runs a page at a time. A conversation that repeatedly stops at the same point during recovery pauses at the configured restart limit. You can continue it or stop it without losing the waiting message or the replies already received.

**For a host**

- RPE 3.2.2.5.12 uses the optional work facts on trace summaries and the restart failure count on a paused conversation. Older traces still have their full details.
- Honor `after` on file listings and the optional ordered page on `StorePort.list`. Follow `sessions.list` through an empty page with `next` while the index rebuilds.
- The durable settings now include `contextReads`, `contextBytes` and `contextRetentionMs` for simultaneous reads, their estimated size and how long Pi keeps idle contexts. Shipped guidance is unchanged.

## 1.2.2.5.05 "Stock" (alpha), 17 Dec 2026

**Mended**

- A conversation interrupted while waiting for helpers can continue after a restart. It keeps the answers already delivered and resumes the unfinished helper, even when that helper was reading several things at once.
- A second interruption before the conversation takes up your message keeps the link to the original work.

**For a host**

- On startup, a local host can call `talks.recover` for an interrupted thread with a message already stored. Pass the original scope, run and agent, the reply sink and a check that the owner and thread are still current. Track the returned promise through shutdown. Settings and shipped guidance are unchanged.

## 1.2.2.5.04 "Stock" (alpha), 16 Dec 2026

**Mended**

- A host can show which call started a helper, even when the same helper returns for another task. The live view picks up the next model call and waiting questions sooner.
- A conversation can return to the same approval after a restart. The harness checks the original task, tool, arguments and permissions again before it allows the write.

**For a host**

- `watches.tracePage` includes the recorded parent run, agent and call in the optional `TraceSummary.parent` field. Older summaries may lack it. Settings and shipped guidance are unchanged.

## 1.2.2.5.03 "Stock" (alpha), 16 Dec 2026

**Added**

- A host can show a page of standing sessions and check a single session again when you press a control. Opening the page no longer requires reading every session's history.

**For a host**

- Use `sessions.standingPage` with the page's row and byte budgets. Follow `next` even after an empty page. Use `sessions.standingSummary` with the exact key before acting and compare both `incarnation` and `rev` alongside your current access and run checks. The existing `sessions.standing` read, settings and shipped guidance are unchanged.

## 1.2.2.5.02 "Stock" (alpha), 16 Dec 2026

**Mended**

- A job can now read the queue while the host prepares it after a restart. Previously that read could wait forever for the same job to finish loading, leaving the Jobs page stuck.

**For a host**

- Pin this build to pick up the fix. Calls from outside recovery still wait for the queue to be restored. The host contract, settings and shipped guidance are unchanged.

## 1.2.2.5.01 "Stock" (alpha), 16 Dec 2026

**Added**

- Hosts can page talks, run watches and shared windows and fetch long fields by range. Evidence records which sources reached a recipient and how far delivery got.
- An assignment can contain smaller pieces of work, each with its own attempt and result. Artifacts keep earlier revisions. A workflow can require a particular revision, lock or approval before a phase, draft change or reply proceeds.
- Agents can ask `@player` a question. The owner can answer a waiting call, retry a failed call or choose a connection, model and effort with `runOn`. When several agents are thinking, the next waiting stretch in the same lane goes first.

**Changed**

- RPH now runs on Pi 1.10.0. Outside tools keep their declared permissions and recovery policy. Pi’s `ContextView` supplies the history of a request. A host can display the exact running version and source revision with `buildIdentity`.

**Mended**

- On reopening a session, the harness reconciles waiting and running tasks with Pi’s records. An answer belongs to the question that was open when the player sent it.

**For a host**

- Install the pinned Pi packages and the matching patches in `package.json`. Bundle the Stock guidance with the tools. When packaging a pinned build, pass the verified commit and tag target to `buildIdentity` from `rp-harness/contract`.
- `createHarness(env)` mounts the local services by default. Authenticate the user in the app and call `localScope(env.id, scope)` from `rp-harness` with the session and turn the app selected. Keep grants, paths and generations out of request bodies. Hosts supplying an explicit authority still supply its matching ports.
- Keep each cursor with its original scope and query. Use the revision from the window head for every section of that snapshot. A missing coverage record leaves delivery unknown. Existing talk reads and live subscriptions remain available.

## 1.2.2.4.21 (patch of "Michel Delving", alpha), 15 Dec 2026

**Mended**

- A wait for a named helper follows that helper across a restart. It distinguishes an answer from an interruption and no longer takes silence for completion. Messages stored while a talk is busy keep their order across a restart.
- When a job asks another agent to do owed work, replaying the same `say` request rejoins the job or returns its saved result or refusal instead of starting it twice. The request counts once against the daily limit. If it never resumes, its reserved place can still count until it expires.
- Closing the harness waits for job starts already under way to reach the queue. Jobs released as it closes wait for restart. A child job’s first call still needs a call left in its parent’s allowance, even if the parent has finished.
- A job now logs missing items from its first agent’s starting window together as information. Other missing attachments still draw warnings. The job record keeps both.

**For a host**

- The contract additions are optional. Pass `talk`’s `options.stored` to acknowledge storage, not an answer. Match approval requests and answers by `question` (`ApprovalAsk.id`), including after restart. Follow `resumed.previousRun` to the talk that continued. Older records may have neither field.
- Keep replay in the order delivered and resume by `seq` per run. A live interruption at close may not be in the saved record. Show only `call_ended.thinkingSummary` as a provider summary; if absent, never substitute raw thinking or streamed text.
- Bundle the updated `guidance/.tools/` files for `delegate`, `delegate.guide`, `job_start` and `say`. Update any overrides of their attachment labels and guide: a helper may get an outline rather than the full text.

## 1.2.2.4.20 (patch of "Michel Delving", alpha), 13 Dec 2026

**Changed**

- Backported the `@earendil-works/pi-ai` `1.10.0` built-in model catalogues onto `@earendil-works/pi-ai@1.8.0` via `patches/@earendil-works%2Fpi-ai@1.8.0.patch`, adding `gpt-6.3-astra` ("GPT-6.3 Astra") on `OpenAI`, `OpenAI Codex`, `Azure`, `OpenRouter`, and `Vercel AI Gateway` alongside updated `OpenRouter`, `Bedrock`, `Fireworks`, `MiniMax`, `OpenCode`, `Radius`, `Together`, `Hugging Face`, `NVIDIA`, and `Baseten` entries while keeping all Pi packages pinned on `1.8.0`.

**For a host**

- A host bundling RPH with its own `@earendil-works/pi-ai@1.8.0` patch in `patchedDependencies` should copy `patches/@earendil-works%2Fpi-ai@1.8.0.patch`.

## 1.2.2.4.19 (patch of "Michel Delving", alpha), 13 Dec 2026

**Added**

- `ModelsApi.models` now resolves saved connections by `id`, exact or case-insensitive `name`, `"default"`, or `null` (and `ModelsApi.limits` accepts `id`, `name`, `"default"`, or `null`), and accepts an unsaved/edited connection draft (`ModelPreviewAsk`) to preview models before saving while keeping stored keys and headers strictly bound to their saved provider and address.
- Built-in providers now query live `/models` endpoints (using provider-appropriate headers, `redirect: "error"`, bounded timeout, and `calls.maxModelListMiB`) and merge newly discovered models with Pi's catalogue while falling back cleanly to Pi's catalogue when no key is set, on OAuth sign-ins, or when `/models` is unavailable.
- `ModelChoice` now includes per-model supported thinking `efforts` read from Pi (`getSupportedThinkingLevels`) for known catalogue models (omitted for unknown live-only models so all efforts remain selectable), and `of: "embedding"` (`ModelListPurpose`) discovers live embedding models sorted first and merges well-known provider defaults for offline use.

**For a host**

- Backward-compatible contract extension (`src/contract/models.ts`): `ModelListPurpose` and `ModelPreviewAsk` are exported, `ModelChoice.efforts` is optional, and `ModelsApi.models` widens its second argument to `string | null | ModelPreviewAsk` and third argument to `ModelListPurpose`.

## 1.2.2.4.18 (patch of "Michel Delving", alpha), 13 Dec 2026

**Mended**

- `write_reply` to a standing writer (`Turn.#writeStanding` and `Team.writeTo`) now passes `purpose: "part"` when waking the writer session, so folder-agent `for.part` settings and context (`given: { "reply:part": "on" }`, style instructions, and `chat:since`) take precedence over `as.session` (`given: { "*": "off" }`) instead of starving the writer of part context.

**For a host**

- Nothing to do: the contract did not change.

## 1.2.2.4.17 (patch of "Michel Delving", alpha), 12 Dec 2026

**Mended**

- Urgent owner steers (`LiveApi.tell` / `Standing.tell` with `wake: true, urgent: true`) now immediately wake standing sessions parked in `listen` (including `listen({ from })`, `listen({ until: ["@peer"] })`, and helper-only `listen({ until: ["helper"] })`) before waited peers or helpers finish, without `HEARD_SIGNAL` ping-pong: `Standing.#give` now calls `#notifyHeard` before returning `at-work` for active steered stretches, `Standing.#unheard` marks urgent owner `rph.said` items as `steered` ahead of turn and `from` filters in both session-level and chat-level scans, and `Team.listen` passes `helpersPending` into `Standing.pollListen` so queued steers short-circuit before re-parking.
- `Turn.#writeStanding` and `Turn.#writeTurnWriter` now track `ReplyDraft` per-part revisions across each `write_reply` call and preserve prose written directly via `window_write(window: "reply", part)` (adopting its writer, beats, `reply_part` trace event, and `reply:<part>` window entry) instead of overwriting the draft part with the writer's final commentary or failing on an empty closing message.
- `Seat.adoptCompaction` and `CompactionTask.beforeCompact` now pass `inbox: loop.inboxPart` into `requestLaid` (and `adoptCompaction` marks kept `rph.said` entries as seen so `#adoptExternalSaid` never duplicates them while `newSaidEntries` matches `requestLaid`'s consecutive same-`byTaskId` grouping), and empty-content `role: "system"` `toolsAdded`/`toolsRemoved` declarations are filtered consistently across `sent`, `#compared`, `adoptCompaction`, `beforeCompact`, `workLaid`, and `fixedContext` (delegating fresh declarations to Pi Durable's `pi.system` layer while still emitting legacy pre-`4.17` `rph.input` tool declarations in `Seat.laid()`), eliminating `Seat.laid()` record-vs-work mismatches after compaction, mid-stretch `rph.said`, and `window(let_go)`.

**For a host**

- Nothing to do: the contract did not change.

## 1.2.2.4.16 (patch of "Michel Delving", alpha), 12 Dec 2026

**Mended**

- `Team.#reach` now resolves a helper's owning standing session via `#starterKey(caller)` (not `d.key` alone) and `task`/`delegate` strip leading `@` from bare definition names, so standing-session `task` helpers naming their own standing definition spawn local sub-agent instances instead of routing back into their parked parent standing session and deadlocking.
- `Team.listen` with helper-only `until` targets now parks directly while named helpers remain active and polls with `onlyUnheard: true` once they have ended (never falling through into `#busyFor` on open ancestor standing sessions), filters a helper's ancestor standing session out of `until` and `ignoreBusy`, and `Team.say` / `Team.#toSession` auto-downgrade `wait: true` calls targeting a helper's own ancestor standing session to passive inbox delivery (`wait: false, wake: false`) while leaving `ask_author` intact.
- Disposable unkept `task` pieces under `tools.readerInTasks: false` now strip `task` and `delegate` (refusing direct calls via `not_allowed`) and raise their default result door floor to `tools.readerInlineTokens` when configured, letting leaf `task` workers read large query results inline in one call while standing leads retain their configured `results.doorTokens`.

**For a host**

- Nothing to do: the contract did not change, and all bare RPH defaults (`tools.readerInTasks: true`) preserve existing behavior.

## 1.2.2.4.15 (patch of "Michel Delving", alpha), 12 Dec 2026

**Mended**

- Concurrent parked `listen()` calls across multiple agents in the same chat no longer enter an infinite `HEARD_SIGNAL` ping-pong wake loop while another peer or helper is still working: `Team.parkListen` and `Standing.enterParkedListen` now register and notify only on a task's first park (tracking all parked `listen` task IDs per chat across both standing sessions and helpers), `Seat.notifyHeard` with `onlyOpenBusy: true` skips tasks waiting on explicit `until` / `untilHelpers` targets, and restart hydration (`resumeParked`) registers already-sleeping `listen` tasks with `notify: false`.

**For a host**

- Nothing to do: the contract did not change.

## 1.2.2.4.14 (patch of "Michel Delving", alpha), 12 Dec 2026

**Added**

- Six backward-compatible reader controls under `tools.*` (`tools.readerMinTokens`, `tools.readerInTasks`, `tools.readerInlineTokens`, `tools.readerMaxCalls`, `tools.readersAtOnce`, and `tools.readersPerStretch`) so hosts can short-circuit small reader payloads inline, omit `question` inside disposable `task` pieces, run single-shot tool-less inline readers up to a token ceiling, cap tool-using reader calls, gate concurrent readers across a chat or team (default `3`), and cap readers per piece/stretch with clean direct fallback.

**Mended**

- Durable trace storage now writes records into immutable 128-record `rph.trace-chunk` pages with coalesced flushes and range-skipping reads (preserving full backward compatibility with pre-`4.14` inline `rph.trace-run` records) and removes full-turn `JSON.parse(JSON.stringify(...))` deep-clones on `readRun`/`readTurn`, eliminating quadratic SQLite base rewrites and main-thread stalls on large turns.
- Completed one-shot `reader` and finished ephemeral sub-agent conversations are now evicted immediately from `Seat.#loops` and per-conversation caches, `Seat.forget()` clears idle seat maps without disturbing recovered `taken-up` entries, `LiveHub` replaces $O(Q)$ queue `shift()` with a head pointer, and `runPattern` bounds its worker regex cache to 256 entries and terminates idle regex workers after 30 seconds.
- Pre-Call-1 external or cascaded aborts now settle as `status: "stopped"` instead of `status: "failed", failure: "model", error: ""`, and aborted tool calls no longer emit a duplicate reworded `tool_ended` claiming invalid arguments after `CUT_OFF`.

**For a host**

- Nothing to do: the contract did not change, and all bare RPH defaults preserve existing behavior until a host configures the new `tools.reader*` settings.

## 1.2.2.4.13 (patch of "Michel Delving", alpha), 12 Dec 2026

**Mended**

- HTTP `429` responses asking for a wait (`Retry-After`) longer than `calls.maxRetryWaitSeconds` now classify as `credit` instead of `overloaded` (while short or un-asked `429` bursts keep retrying), and a shared per-connection cooldown circuit breaker keyed by `(user, connection.id, credentialFingerprint)` short-circuits queued calls in milliseconds with zero network spam until the reset window elapses (capped at one hour) or credentials change.
- Confined `reader` agents can now read and search their own spilled `queries/` and `cache/` output files while still refusing every other path or traversal in the tree, `gateToolSchemas` strips `question` (and unreachable `into`) from every tool's `properties` and `required` when running as a `reader`, and reader-backed `chat_read` calls with `question` read up to `Math.max(tools.perCall, 50)` messages per call while non-question `chat_read` keeps `tools.perCall`.
- Resumed standing conversations now hydrate still-allowed `AgentDoc.modelTools` tools into `AgentRunner` (and filter out tools cleared by a handoff/reset or no longer allowed) so Pi Durable and the runner agree on callable tools and `call_started.tools`, while unheld or aborted early returns from `AgentRunner.#execute` are marked errors so `Seat.#misfitOf` never logs false-positive `dataSchema` warnings.
- `window()` and standing handoff/holding views now exclude `call:*`, `piece:*`, `thinking:*`, and `work:*` items belonging to discarded off-path turns so standing sessions are not offered bring-back candidates from stopped swipes.

**For a host**

- Nothing to do: the contract did not change.

## 1.2.2.4.12 (patch of "Michel Delving", alpha), 12 Dec 2026

**Mended**

- Cross-conversation `StandingRecord.begin`, `seat.byReference`, and `giveBackSaid` resolution now locate pre-fork entries across conversations and preserve `needsFork` and `carry-view` on `isEarlierBuild` sessions, automatically healing standing sessions left forked across conversations on swipe without manual database edits.
- `handoffWindow` now records its own decoupled housekeeping stretch (`handoff: true`, stopping both `requiredCoverOf` and `buildPastPieces` walks at the reset checkpoint) so swiping the preceding turn preserves manual housekeeping, while post-turn off-turn stretches (`turn === ""`) stay ordered at the tip after their base turn and `Scope` normalization omits empty `turn: ""` before reaching host ports.
- Standing setup and piece failures now emit `SAID_UPDATE` (`failed`) with the real failure reason before aborting the task and log visible trace fault events instead of reporting `"it was stopped"`; `SharedWindows.write` now honors `writeGranted`, turn-scoped scene/campfire window `carry` uses release-point watermarks, `closed-scenes` markers are scoped to their closing turn and reverted on `turnLeft`, and `@<CharacterName>` / `@character:<Name>` route via `NamesPort.played` to active ensemble and understudy sessions.
- Code-enforced `reader` path confinement now guards `file_read`, `file_find`, and `file_write` against out-of-scope access, the gate now exposes `into` only when `window` reach is granted and omits `question` inside `reader`, `keptName` hashes long names with bounded SHA-256 filenames (`< 100` bytes, preventing `ENAMETOOLONG`), and delegated `reply:part` references resolve through the host `ContextPort`.
- Standing-lead turns now match two-step `#writing`/`#written`/`#watch`/`#late` intent parity, watcher-backed guidance and settings caching with cold-open coalescing eliminates redundant startup reads, per-contentHash config warnings are deduplicated, and `window.guide.md` and `gap_check.md` clarify store boundaries.

**For a host**

- Nothing to do: the contract did not change.

## 1.2.2.4.11 (patch of "Michel Delving", alpha), 11 Dec 2026

**Mended**

- `SAID_REPORTER` now reads settled answers from `settled.conversationId` (and tracks `nextConversation` across `SAID_UPDATE` `retry` signals when `StandingRecord.begin` forks a standing session onto a new conversation on swipe or branch), fixing silently dropped empty answers (`"@gm answered:"`) across conversation forks.
- Pi Durable parked `listen()` calls now register and clear parked-listen task IDs on the caller's standing session, notify sleeping peers via `HEARD_SIGNAL` after the tool task commits `sleeping`, and consult durable parked `listen` and `say` tool states during `pollListen` / `#resting`, eliminating mutual-wait deadlocks between concurrent listening or waiting agents.
- Standing-lead turns now record `#leadOn` before `#playStandingLead` so orderly closes (`SIGTERM` / `harness.close()`) persist `halted` records, leave mid-setup and in-flight stretches cleanly without `"Session is closed"` error logs, report `parked: true` in `Harness.resumable` for standing-lead work, and resume both the standing lead and its parked peer stretches on `TurnRequest.resume` without replaying completed calls or duplicating the turn's input.

**For a host**

- Nothing to do: the contract did not change.

## 1.2.2.4.10 (patch of "Michel Delving", alpha), 11 Dec 2026

**Mended**

- `Jobs.#recover` now defers starting recovered jobs until recovery finishes and marks the user recovered before calling `#next()`, preventing a mutual-await deadlock whenever a resumed job's `given` view or tool calls `jobs.list()` during startup; sibling standing jobs sharing a `(chat, key)` no longer clobber a resumed job's `standingRestartRun`, pre-aborted `rph.job` tasks whose `pi.generation` already ended `"aborted"` are cleaned up and marked `"interrupted"`, and `Seat.close()` now releases waiting `rph.job` anchors so `Seats.close()` never hangs.
- Standing-session context reconciliation no longer fails with `"record differs from the agent's work"` after parallel tool-call restarts or window edits: `StandingRecord.begin` reads context up to `fromEntry` (`liveNow.first - 1`) to include recovery `pi.tool-result` entries written after `base.last`, `editsOf` splits multi-entry replacement spans across `assistant`/`toolResult`/`user` boundaries so `pi.assistant` messages are never merged into earlier entries, `Seat.#compared` aligns `wanted` to Pi Durable's `orderToolResults` invariant, and `buildPastPieces` guards against pre-existing merged `replace` entries.
- Stopped `wait: false` async helpers (`HELPER_REPORTER`) and stopped standing stretches (`Standing.#answer`) now deliver `helper_failed` and `said_failed` notices passively (`wake: false`, `urgent: false`) so stopping a turn, job, or session never wakes resting sessions back up.
- Non-waiting, unpurposed agent `say` calls to a resting standing turn lead after its turn has ended/released now land passively in the lead's inbox for the next player turn instead of waking a ghost turn between player messages.

**For a host**

- Nothing to do: the contract did not change.

## 1.2.2.4.09 (patch of "Michel Delving", alpha), 11 Dec 2026

**Mended**

- Standing sessions that batch an older unplaced inbox item with a newer child turn's waking words now anchor their chat-line check and waking cause on the newest active standing-lead waiter or waking item rather than the oldest item, preventing live child turns and waited calls (`say` with `wait: true`) from being dropped as off-path.
- Dropped, off-path, stopped, or failed standing-generation items now always settle pending standing-lead waiters and parked `say` (`wait: true`) callers immediately instead of leaving turns or agents blocked indefinitely.
- Standing-lead turns now race their wait against the turn's halt signal so stopping a turn or hitting its time limit exits promptly even while the standing lead's piece is still queued behind earlier work.
- `LiveApi.stopTurn` now stops standing work in both owed-only (`only: "owed"`) and full-turn stop modes, halts turn-spawned jobs alongside standing stretches on a full stop without waking the lead with a failure notice, and disarms queued waking inbox waves before and after stopping active generations.
- `LiveApi.stopSession` now clears queued waking items and disarms queued inbox waves on the session even while an active stretch is running, settling any parked `say` (`wait: true`) waiters and bringing the session completely to rest with zero follow-up stretches.

**For a host**

- Nothing to do: the contract did not change.

## 1.2.2.4.08 (patch of "Michel Delving", alpha), 11 Dec 2026

**Mended**

- Standing-session failure notices no longer trigger ping-pong wake loops when a failure-handling stretch itself fails: terminal answer and failure notices are never answered with further failure notices, stretches woken solely by terminal notices never trigger second-hop failure wakes, and account-wide credit or authentication failures (`402`, `401`, `403`) deliver failure notices passively into the recipient's inbox without waking resting sessions into doomed calls.
- `file_read` now honors `start` and `end` line ranges when `how: "whole"` is requested, returning the requested line slice unclipped without falling back to reading the entire file from line 1.

**For a host**

- Nothing to do: the contract did not change.

## 1.2.2.4.07 (patch of "Michel Delving", alpha), 11 Dec 2026

**Added**

- `StandingWindowView.lastHandAt`: optional timestamp of the latest `letGo` or `handoff` performed by another's hand on a standing session (`SessionsApi.holding`), persisted in the session's `rph.standing` index.

**Mended**

- `Standing.#windowKey` now resolves a non-empty standing session id before calling `FilesPort` (`guidance` and `windowRatio`) whenever the chat has no known `"scene"` head session (`head().session === ""`), so `SessionsApi.holding`, `letGo`, and `handoff` never fail strict host `safeId` validation after a restart or update before Turn 1.
- `StandingRecord.begin` now stops classifying a carried earlier-build standing session as an un-reset `rph.view` stretch once a newer `pi.reset` exists after `rph.view` (such as from `SessionsApi.handoff`), and records the post-reset context in `laidAt` so the next piece starts cleanly from the handoff note instead of re-expanding the pre-handoff Build-4 window.
- `StandingRecords.holding`, `letGoWindow`, and `handoffWindow` now fall back to earlier-build `rph.stretch-window` and `rph.window-text` records when no native `rph.window` entry exists yet, restrict un-reset earlier-build reads to the active `rph.view` slice so dropped pre-`rph.view` tool results are never resurrected, report true context token counts after handoff, and immediately update the tip stretch's `window.tokens` so `SessionsApi.standing` and `SessionsApi.holding` agree without waiting for a model call.

**For a host**

- Optional additive field `StandingWindowView.lastHandAt?: number`; no breaking contract changes.

## 1.2.2.4.06 (patch of "Michel Delving", alpha), 11 Dec 2026

**Mended**

- Stopping or ending a resumed standing-session job after a restart (including answering `{ go: "end" }` to an `"asking"` job) now propagates its abort signal into `Standing.resumeJobStretch`, stops stretches whose cause aborted during asynchronous setup, aborts any surviving parked `pi.generation` task cleanly without keeping it live, and prevents `Seat.run` / `AgentRunner` from starting a fresh `continue` run or waking a `HOLD` gate after an abort.

**For a host**

- Nothing to do: the contract did not change.

## 1.2.2.4.05 (patch of "Michel Delving", alpha), 10 Dec 2026

**Mended**

- Detached background jobs (`job_start` and `say` with `for: "owed"` and `wait: false`), background and parked helpers, and standing session generations no longer inherit the caller tool's Pi Durable call context, and `Seat` clears a tool call's active handle as soon as the call finishes so late background work never fails with `"Task <n> invocation has ended"`.
- `Images.processor()` now validates and locates `pi-images.wasm` without compiling the WebAssembly module on the harness's own thread, caching validated and compiled modules by file identity across harness instances.
- `NodeFileWatcher` in the patched `@earendil-works/pi-durable` environment now detects renames and recreations of watched ancestor folders on macOS and schedules multi-step FSEvents settle rescans under heavy load.

**For a host**

- Nothing to do: the contract did not change.

## 1.2.2.4.04 (patch of "Michel Delving", alpha), 10 Dec 2026

**Added**

- **Agent definitions and profiles as folders.** An agent definition may be a folder (`<agents>/<name>/`: `agent.yml`, `PROMPT.md`, `config.yml`, `tools.yml`, `skills.yml`, `permissions.yml`, `context.yml`) merged key by key across `_all/`, `_tier.<tier>/`, `_lane.<lane>/` and the four levels, with scenario and purpose overrides (`as.<scenario>.*`, `for.<purpose>.*`); a profile is a folder under `.profiles/<slug>/` (`profile.yml` and `<row>/config.yml`). Single-file `<name>.md` definitions keep working alongside them.
- **Rights on tools, speech, starts, windows, replies and sessions.** `permissions.yml` governs whom an agent speaks to and starts, whether it draws, which shared windows it reads, writes or owns, whether it mends or releases a reply, which standing sessions it reads, pauses, stops or tidies, and host tool rights (`HostTool.right`). Tools whose right is `no` are neither offered nor found.
- **Standing leads, work owed and async helpers.** A turn's lead may itself be a standing session (`standing: true`), releasing the reply as soon as prose is ready while post-release housekeeping and owed work (`JobsApi.owe`, `say { for: "owed" }`) finish in the background (`TurnEvents.settled`). `delegate` and `task` accept `wait: false` on a session's seat, delivering finished answers as passive words (`listen { until }`).
- **Four-tier speech, mid-work hearing and helper speech.** `say` reports true delivery status (`at_work`, `woken`, `queued`, `window`), numbers lines in shared windows, steers waited-on questions into a working session when `hearsAtWork` is on, tells non-waiting speakers and the lead when a target's piece fails with why, lets helpers with `permissions.speak` speak to sessions and windows, and routes `ask_author` across four durable tiers.
- **Reply parts in flight and the `session` tool.** Any tagged piece holding `reply.mend` or `reply.release` may write, mend or release the turn's reply; `write_reply` takes `beats` and writes up to `reply.partsAtOnce` parts concurrently; `reply_release { through }` streams parts out one at a time when `reply.releaseParts` is on (`TurnEvents.partReleased`). The `session` tool lets permitted agents read, pause, stop, or apply zero-call `let_go` and `handoff` edits directly on another standing session's conversation.
- **The door on large answers, `into`, named session past and the net.** Reading tools (`HostTool.reading` and RPH's own) and attachments pass `results.doorTokens` (default `6000`), laying oversized texts as one line and an outline (`whole: true` brings the whole; `into: "<window>/<part>"` writes straight into a shared window). In standing sessions, `window` names `piece:<turn>`, `scene:<id>`, `thinking:<turn>` and `work:<n>..<m>`, and Pi Durable's net summarizes older pieces past `sizes.compactAtWorkTokens` or `sizes.compactAtCloseTokens` while keeping them recoverable by `bring_back`.
- **Code mode, picture drawing, classifier rules, deferred background calls and MCP sign-in.** Built on Pi 1.8.0: `codemode` runs sandboxed JavaScript over an agent's tools once switched on (`codemode.*`); `picture_draw` draws and fits images (`pictures.*`, `calls.pictureFitSeconds`); rule questions can run on a classifier model (`rules.classifier.*`); background jobs and owed work can ask for lower-price deferred execution (`calls.deferred*`); and HTTP MCP servers support OAuth 2.1 + PKCE sign-in (`external.signIn`, `mcp__<server>__<tool>`).

**Changed**

- **Complete Pi 1.8.0 runtime foundation, one database per chat and one session record.** Every chat keeps one SQLite database (`DurablePort.file({ user, chat })`) carrying earlier root-session databases on first open without modifying them (`SessionsApi.earlier`), forgetting sessions cleanly (`SessionsApi.forget`, `compactStore`), and backing up via `copyStore`. Each session's record, cache, window edits (`rph.window`, `pi.reset`), approvals, parked waits, run compaction and swipes/forks live natively in Pi Durable entries and documents; legacy `.jsonl` session files are still read and never written again.
- **Cached opening threshold.** Each agent's opening block lives in Pi `SystemEntry` prompt sections; changes within `sessions.openingChangedShare` (`0.25`) preserve the cached opening prefix and lay section updates after the briefing.
- **List coercion and spend recovery.** Any tool schema expecting a list accepts a JSON-encoded list sent as text; cut runs record per-call spend (`jobs/spent/<job>`) and make up unrecorded call ends across restarts without double-counting; RPH requires Bun `1.4.4` or later where `durable` is given (`bun_too_old`).

**Mended**

- `.rules/consent.md` is now `.rules/improvising.md` (`guidance/moves/rph.yml`), grounding improvisation in looking first with `gap_check`.
- Per-agent settings (`agents.*`), profile tables (`profiles.*`) and session profiles (`standing.<key>.profile`) moved out of `config.yml` into agent and profile folders, with `DefinitionsApi.unread` and `DefinitionsApi.compare` / `compareAll` supporting lossless host migration.

**For a host**

- Require Bun `>= 1.4.4`, carry RPH's `patchedDependencies` and `patches/` (`pi-ai`, `pi-durable`, `pi-codemode`), allow `rp-harness/pi` (MCP protocol types and BM25 `rankDocuments`), and pass `{ codemode, pictures }` worker paths to `createHarness` in bundled builds.
- Update `DurablePort` (`file({ user, chat } | { user, session })`, `earlier`, `earlierSessions`), `FilesPort` (`readBytes` span, optional `watch`, `moved`, `carried`, `Layer.folders.profiles`), `ApprovalsPort` (`asked`, `settled`, `harness.approvals.answer`), `StorePort.jobs.delete`, `TurnEvents` (`partReleased`, `settled`, `picture`, `forgotten`), `SwitchesPort` (`code-mode`, `mcp-sign-in`), and `NamesPort` (`played.user`, `canRead`), and await `live` pause/letGo/stop promises.
- Use `harness.watches` (`watchConversation`, `watchLive`, `transcript`, `watchTaskGraph`, `runRecords`, `turnRecords`, `watchTrace`) and `harness.telemetry` instead of reading legacy transcript or trace files by path.

## 1.2.2.4.03 (patch of "Michel Delving", alpha), 6 Dec 2026

**Mended**

- **A wait into a shared window holds every member it wakes.** Since 1.2.2.4.01 each member's name was looked up just before that member was given the words, and a member whose stretch ended while a later name was still being found ended the wait with its own answer alone. Every name is now found first, every member found is put on the wait together, and only then are the words given.
- **A name among a window's members that finds nobody is told to the speaker.** That member is given nothing and makes no session; the others are given the words and answer as before; and after their answers the speaker reads, for each such name, the line a `say` to that name alone is answered with (`said_off`, with the nearest names where the host gives them). Where every name finds nobody, the answer is those lines alone and nobody is waited on.
- A wait into a window whose words could be given to no member answers at once that no member was woken (the `none` form of `said_window`). It used to wait until other words came into the window, which in a window with no other member meant the owner's.
- A wait is taken back when its words cannot be given (a lookup or a session's store that fails): the speaker's call fails with the cause, and the sessions it would have waited on are no longer held as busy.

**For a host**

- Nothing to do: the contract did not change. `say` into a window may now answer with one line more for each name `names.played` finds nobody for.
- Known, and unchanged by this patch: a wait into a window that is given to members and wakes none of them (leads only, or `wake` false or left out) waits on the window's next words. Where the only other member is itself waiting on the speaker, both wait until the turn is stopped.

## 1.2.2.4.02 (patch of "Michel Delving", alpha), 6 Dec 2026

**Mended**

- **What is new since a session last worked stays in its work.** In 1.2.2.4.01 every item handed again took the place of the one before it. That is right for an item that says how things stand, and wrong for one that says what has happened since: a session lost what it had been handed a stretch earlier. A host's view now says which of the two it gives, and a standing session keeps every copy of an item that adds where it was laid: the newest as `given:<name>`, each earlier one as a thing of its own, `earlier:<n>:given:<name>`, which its agent lets go and brings back like any other.

**For a host**

- `ContextBlock` may carry `adds: true`: what the block gives is added to what was handed under its name before, and never takes its place. A host marks so each view that gives what is new since a stretch (`AttachMoment.stretch`). A block without it is a state, replaced as in 1.2.2.4.01.
- A session played on 1.2.2.4.01 reads as it is: a copy that build replaced stays replaced, and the copy it kept becomes the first earlier one when the next piece comes.
- An item that adds and is also given at hand writes the provider's cache again from the stretch before at each new piece, because the earlier copy's line is made again under its new name. Given whole, nothing before the newest copy moves.

## 1.2.2.4.01 (patch of "Michel Delving", alpha), 6 Dec 2026

**Added**

- **Things at hand.** A name in a definition's `given:`, `purposes:` or `opening:` written `at-hand:<name>` is found as any other and never laid whole: it stands in the agent's window as one line (what it is, its size, the call that brings it whole), and the agent brings it whole with `window` when its work needs it. `at-hand:prompt:kind(<kind>)` gives each slice of the kind as a thing of its own. An agent that holds no `window` is given such an item whole.
- **A web search that fails says why.** `WebSearchPort.search` may fail with a cause (a status, a web page where results were asked for, no answer in time, unreachable, sent elsewhere), and `web_search` tells the agent that cause in the words of `.prompts/base-tools.md`.
- The setting `embedding.inputTokens`: how much of one text is sent to the embedding model.

**Changed**

- **What a standing session's stretch is handed is a thing of its window**, `given:<name>`, which its agent lets go and brings back. An item handed again because its text changed takes the place of the one before it, so a session holds each item once.
- A request of an agent that holds no tool is not written to the provider's cache: it makes one call, and nothing reads it again. The lead, a turn's writer and a standing session's stretch are read again and ask what the settings say, tools or none; an agent's own `agents.<definition>.cacheRetention` stands over this.
- A turn's writer is kept warm between the parts of a reply for as long as the reply is not released, as an agent that waits on others is.
- `repeat: once per session` counts for a standing session alone: a rule that fired for one character's session still fires once for another's.

**Mended**

- **A session named by a name.** `say`, `listen` and a shared window's members resolve `@<definition>:<name>` through the host to the session's key, as `delegate` does. A name the host finds nobody for makes no session and is answered with the nearest names.
- An embedding call no longer fails on one text longer than the model takes: the text is embedded from its start, and where the model still refuses it, it is cut again and sent again.
- A writer's records in the trace name its tier and lane.
- **A thing brought back into a window was laid again at every later stretch** of a standing session, and at each restart of a lead whose session is kept on a seat: one copy more each time. It is in the session's work once.
- A thing let go in an earlier stretch is found again by what stood in its place when it was kept, whatever the words of its line are now; one that cannot be found is listed as gone and still comes back.

**For a host**

- `NamesPort` may give the nearest names (`near`); a host that gives none is answered without them.
- A host that names a definition's items with `firstOff` names them with `marksOff`, which takes off `at-hand:` as well; both are in `rp-harness/helpers`, with `AT_HAND_MARK`.
- A host's web searcher fails with one of the contract's causes where it can tell one (`WebSearchCause`, as the error's `cause`); any other failure is worded as before.
- The trace's `window` event has one more action, `replaced`: the copy of a handed item that left when a newer one took its place.
- A host that replaces one of these files by name brings its copy up: in `.prompts/window.md` the lines `at_hand`, `replaced`, `unreadable` and `shared_no_member`, and `at_hand` in `item`; in `.prompts/delegation.md` the line `listen_nobody`, and `near` in `said_off`; in `.prompts/base-tools.md` the line `web_failed`; in `.tools/window.md` the sentences on handed items and on things at hand.
- A standing session's seat keeps each text its window holds once, in a document of a new kind (`rph.window-text`). Nothing an earlier build stored is changed or removed. A text that cannot be read from the store leaves its thing listed, answered with the line `unreadable`, and it comes back once the text can be read. A session this build has played is not for an earlier build to go on with.
- **A session an earlier build stored keeps the copies that build laid in it.** They are not things of its window, and where such an item later changes the older copy stays beside the new one until the session is compacted or opened afresh.
- A seat's record of each stretch still stores whole every message the window itself laid (a thing brought back after the work among them), once for each stretch. The requests carry it once.
