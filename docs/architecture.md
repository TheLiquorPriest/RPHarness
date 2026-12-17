# Architecture (`RPH 2.1.1` "Barad Eithel")

## 1. Daemon & Per-Session Worker Isolation (`src/daemon/`)

`createRphDaemon({ dataDir, host?, port?, workerMode?, ... })` owns only the `index.sqlite` session catalog, HTTP/WebSocket Chord host (`/chord`, `GET /`, `GET /assets/rph-app.js`, `/api/v2/*`, `/mcp`), and worker supervision. Every session's Pi Durable SQLite database (`session.sqlite`), model calls, compaction, and tool execution run inside an isolated worker process:

- **`workerMode: "plugins"` (default source/dev mode):** Supervises workers via `@earendil-works/chord/workers` (`createWorkers`).
- **`workerMode: "prebuilt"` (bundled production mode):** Runs `PrebuiltWorkerSupervisor` over Chord `Host.route` + detached `child_process.fork` (`serialization: "advanced"`, `ipcLink`, `processLock`, process-group `SIGKILL`) with **zero runtime `esbuild`**. Run `bun run build` (`scripts/build.ts`) to produce `dist/rph-server.js`, `dist/rph-worker.js`, and `dist/rph-app.js`.

## 2. Frozen Chord Contracts (`rp-harness/contracts`)

| Contract | Address | State & Purpose |
|---|---|---|
| `CatalogContract` | `rph.server` | `sessions`, `workers`, `ready`; session CRUD, worker `retryWorker`, `migrateLegacy`. |
| `SessionContract` | `rph.session:{id}` | `pid`, `view`, `taskGraph`, `actors`, `rooms`, `pendingApprovals`, `pendingQuestions`, `contextInventory`; `submit`, `continueRun`, `abort`, `entries`, `configure`, `fork`, `compact`, `windowOp`, `answerApproval`, `answerQuestion`, `excise`. |
| `ConversationContract` | `rph.session:{id}` | Keyed by `{ id, conversationId }`; streams live `view` + `contextInventory` over Chord delta for zero-polling `openChild(conversationId)`. |
| `RoomContract` | `rph.session:{id}` | Shared room messages, revisioned parts, and membership (`postMessage`, `listMessages`, `updatePart`, `addMember`, `removeMember`). |
| `ConfigContract` | `rph.server` | `settings`, `guidanceLayers`, `providers`. |

## 3. Unified Core, Zoomable Context & Guidance (`src/core/`, `src/context/`, `src/guidance/`, `src/models/`)

- **Actors & Rooms:** Every lead, standing character, and subagent owns a private Pi `Conversation`. Shared rooms (`play/<name>`) and private knots (`play/<name>/<a+b>`) enforce membership walls structurally; `say` and `listen` coordinate across restarts on `RoomSpeechSignal`.
- **Zoomable `window` & Excision:** `let_go` appends Pi `ContextEdit` (`omit`/`replace`); `bring_back` restores from immutable Pi entry history; `handoff` resets cleanly. `excise(actorId, entryIds, replacement?)` applies a pre-wake `ContextEdit` and fences restoration without leaking retracted lines into model attention.
- **4-State Attachment Fidelity:** Attachments resolve deterministically to `required_read`, `required_outlined`, `reference`, or `missing`.
- **Native Compaction & Calibrated Models:** `CompactionTask` runs via `guidance/.prompts/compaction.md` (zero Pi hardcoded summary prose) using learned `Model.estimate` ratios. `D43` retry separates provider rate limits from refusals and routes refusals to configured fallbacks.
- **Pi Patch Ceiling (`< 25 KB`):** Only 7 minimal hooks (`D1a`, `D2`, `C1`, `A1`, `A2`, `M1`, `M2`) live in `patches/`, mechanically enforced by `bun run check:limits` (`< 25,600 B` total, every `src/` file `<= 800 LOC`).
