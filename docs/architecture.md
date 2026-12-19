# How a session runs

A session brings people, Pi agents and external programs into the same rooms. A participant has a **seat**. A seat can have a private conversation, share messages with other seats and work on a common artifact. The daemon keeps that state available even when no session process is running.

To try a session, start with the [CLI and terminal](cli-and-tui.md) or the [web studio](ui-kit.md). For an existing installation, see [storage and migration](migration.md).

## Read a session or run a turn

`createRphDaemon({ dataDir })` starts a Chord host, a PostgreSQL catalog, a read plane and a worker supervisor. The browser, terminal and headless client use the same contracts.

| Operation | Where it runs |
| --- | --- |
| Browse sessions, page through entries, inspect context or preview a seat | The daemon reads PostgreSQL directly. The warm read target is `< 5 ms` with zero session workers started. |
| Submit input, continue a turn or change an artifact | A session worker opens Pi Durable over `PostgresStorage`. It runs the model, tools, approvals and compaction. |
| Follow a running conversation | Chord sends changes over `/chord`. A read-plane client keeps its transcript when it switches to a live worker. |

The supervisor sends structured startup data over V8 IPC, including model and tool definitions. Each active session can run in its own process. When that process exits, the durable conversation, pending decisions and task checkpoints remain in PostgreSQL. See [protocols](protocols.md) for host interfaces and worker retry.

## What each seat can see

`pi-multiplex` gives `pi_agent`, `human` and `external` seats the same addressing, mailbox and coordination rules. A human can satisfy a wait just as an agent can. A seat's capabilities and a channel or artifact's **membrane** determine visibility. Explicit denial wins, a supplied allowlist must include the seat, and the seat must have every required capability. A projector can omit a payload or expose only selected fields.

For example, an editor and a reviewer might share a public draft room. An editor-only channel can hold private notes. Ask `readMultiplexView({ id, viewerSeatId })` for the reviewer's view to see the shared material without those notes. The server applies the membrane before returning the view.

Channel type and delivery are independent choices. The four types are `public`, `private`, `backstage` and `ruling`. For delivery, choose when the recipient should act.

| Delivery | Effect |
| --- | --- |
| `wake` | Request a turn from the recipient. |
| `steer` | Send input into an active turn. |
| `passive` | Leave the message to be read without waking the recipient. |
| `staged` | Hold delivery in a named stage queue until `drainStage` releases it. |

A barrier can wait for `any`, `all` or a `quorum` of the target seats. The mailbox checks unread messages and registers the wait in one transaction. A reply that arrived before the wait counts. Reporting a seat fault signals affected barriers so they can settle or return the fault.

## Edit, rehearse and promote

An artifact has ordered parts and a revision history. Use compare-and-swap (CAS) with `expectedRevision` or `expectedPartRevision` when editing. If a revision has moved, read the latest version before applying the edit again. Authors can release through a particular part, collect sign-offs, lock the artifact and later amend it with a reason.

A copy-on-write (CoW) fork records the parent's committed sequence in a lineage header. Creating the fork is `O(1)` in the size of the parent's history. Reads combine the inherited state at that cutoff with the child's changes. Deep ancestry is compacted into a base checkpoint. For an initialized session, create a rehearsal with the catalog client.

```ts
const rehearsal = await catalog.createSession({
  parentSessionId: original.id,
  fork: { mode: "cow", disposition: "rehearsal", label: "Alternate ending" },
});
```

Use `promoteArtifacts` on the original session to bring back selected artifacts, or `discardBranch` on the rehearsal to retire it. Promotion leaves the rehearsal conversation separate. Deleting a parent with live descendants returns HTTP `409`.

## Prompt order and the context window

The four-zone KV-cache compiler, `compileZonedPrompt`, places the most stable material first. It sorts by zone, order and block ID, and rejects a block that changes more often than its zone permits.

| Zone | Highest permitted volatility | Typical content |
| --- | --- | --- |
| Zone 0 | `static` | Instructions and stable tool definitions |
| Zone 1 | `session_stable` | Seat identity and workspace guidance |
| Zone 2 | `working_set` | Reference material and summaries |
| Zone 3 | `volatile` | New input, notices and the latest turn |

Providers that support ephemeral cache breakpoints can receive one at the end of each populated zone through Zone 2. Compare the estimated token counts and cumulative prefix hashes with `diffPromptZoneBreakdowns` to locate the first change. A change in Zone 3 leaves the earlier prefixes intact.

The transcript records history. The context window selects what the model sees next. The `window` tool lists entries and uses Pi Durable context edits to change that selection. Use `let_go` to omit or replace an entry and `bring_back` to restore the original. For example, a client can restore entry 42 with `await session.windowOp({ action: "bring_back", entryIds: [42] })`.

Restoration follows the full active ancestry, including entries more than 50 positions behind the head. Restoring an entry already in context is idempotent. `handoff` starts a fresh window with the selected material. Excised entries stay excluded from restoration.

## Model calls, tools and recovery

- `createRphModels` uses Pi AI for generation and exposes `embed`, `classify` and `generateImages` for providers with those capabilities. Embeddings require a registered embedding provider. The model layer supports step-based OAuth, Bedrock and OpenAI-compatible connections.
- Each seat's `AgentDoc.thinkingLevel` is clamped to the resolved model's supported efforts. `AgentDoc.tools` controls the tools a conversation may discover and invoke. An explicit empty list selects none. Seat restrictions also apply inside `tool_search` and codemode.
- `createRphFitImagesExtension` provides `fitInput` for fitting images before admission and Pi hooks for tool results and requests. A worker runs the image processor with the bundled WASM.
- A provider refusal and a rate limit have separate retry policies. When a configured fallback takes over, the model change and a receipt commit together. The receipt identifies the attempt, reason and both models. It can include the request body with credential fields removed, so treat receipts as conversation data.
- QuickJS codemode journals nested calls and their results through Pi Durable. Recovery matches each call's sequence, tool name and argument digest, then delivers recorded results in order. Committed calls do not repeat their effects. A mismatch stops replay.

The `@earendil-works/pi-telemetry` integration defines seven redacted spans. `rph.model.call` and `rph.prompt.zones` cover usage, cost and cache behavior. `rph.tool.call` and `rph.codemode.run` report duration, errors and replay counts. `rph.worker.lease`, `rph.multiplex.barrier` and `rph.acp.turn` describe worker state and coordination. Span attributes use selected identifiers, hashes, counts and outcome codes. Prompt bodies, tool arguments and credentials stay out of these spans.

## Package layout

The compiled pure-ESM ABI supports Node.js v22.23+ and Bun 1.4.5+. `bun run build` emits JavaScript, TypeScript declarations and source maps under `./dist/`. Consumers can import the package without a TypeScript loader.

| Import | Use |
| --- | --- |
| `rp-harness` | Daemon, storage, session runtime and protocol integrations |
| `rp-harness/contracts` | Chord contracts, schemas and build identity |
| `rp-harness/helpers` | Shared helpers and shipped guidance location |
| `rp-harness/mcp` | MCP and JSON-RPC helpers |
| `rp-harness/client`, `rp-harness/sdk` | The same headless client module |
| `rp-harness/ui` | Preact components and DOM mounts |

Keep the four `@earendil-works` peers `chord`, `pi-durable`, `pi-schema` and `pi-telemetry` at **1.10.0** in lockstep with `pi-multiplex`. The unbundled library shares those singletons with its host so document tokens, schema validators and task registrations retain their identity.

Both `dist/daemon/index.js` and the bundled `dist/rph-server.js` locate `dist/workers/rph-worker.js` automatically. Keep `codemode-worker.js` with `quickjs.wasm` and `pi-images-worker.js` with `photon_rs_bg.wasm` in that same `dist/workers/` directory. The browser bundle is `dist/rph-app.js` and the executable is `dist/cli/index.js`.

Keep `guidance/` alongside `dist/`. Hosts that verify build identity with `metadata` also need the package's `VERSION`, `names.json`, `package.json` and `CHANGELOG.md` at the package root.
