# Writing a host

A host gives RPH an *environment*, its side of the contract in `src/contract/` (`Environment`), and
calls the harness `createHarness(env)` gives back. RPH knows no chat application and no game
engine: everything it reads or keeps goes through these ports. Two hosts exist: RPE, and the folder
host in `src/hosts/folder/` ([folder-host.md](folder-host.md)), a whole host in a few files to read
beside this page.

A host imports only `rp-harness` (`createHarness` and the contract's types), `rp-harness/contract`,
`rp-harness/helpers` (the settings list and its check, the owner-only list, `placeOf`, `runPattern`,
`renderTemplate`, `templateOf`, `SHIPPED_GUIDANCE`, `keptLoreFile`, `firstOff`, `FIRST_MARK`, `marksOff` and `AT_HAND_MARK`,
the rule of a definition's own wording: `ownName`, `wordingOf`, `mergedLineSet`, the disk a host's
files stand on: `machineEnv`, `hostDisk`, `sameFile` and Pi's file types, [below](#a-hosts-files-on-pis-environment),
and `readList`), `rp-harness/pi`, `rp-harness/hosts/folder`, `rp-harness/testing/rig` and `rp-harness/testing/kit`.

`rp-harness/pi` is what of Pi a host takes through the harness, at the version the harness pins, so
that it never pins a second Pi: `pi-mcp`'s protocol layer (the content of a tool's result, JSON-RPC's
messages with `parseJsonRpcMessage`, their guards, error codes and errors, and the protocol's types
and versions; no client and no transport), for a host's own MCP server, and Pi's ranker
`rankDocuments` with the `SearchDocument` it ranks (BM25, as the harness's `tool_search` ranks), for a
host's own search. It is Pi's code unchanged; a thing is added to it only when a host's task names it.

A list a model sends as text is read as the list before Pi checks the call, for every tool, a host's
as well as the harness's own: where the tool's schema refuses a string and takes a list, a text that
is, trimmed, the JSON text of a list and nothing else is that list (parsed by pi-ai's
`parseJsonWithRepair`, which only escapes a raw control character between quotes and doubles a
backslash before a character that is no escape; it never adds quotes or brackets). Any other text,
and any text where the schema takes text, reaches Pi's coercion as it was sent, which makes a single
value a list of one. A host's tool so gets a declared list as the list. For an argument its tool
leaves unchecked, a host reads a list by `readList(value)` from `rp-harness/helpers`: the same parse,
a list as it is, the JSON text of one as that list, anything else `undefined`.

RPH runs on Pi's packages as this repository patches them (`patchedDependencies` in its
`package.json`, the files in `patches/`). A patch reaches only the project whose `package.json` names
it, so a host that installs RPH carries the same entries and the same patch files, Pi's code mode
(`@earendil-works/pi-codemode`) among them, at the versions RPH pins.

RPH runs on Bun 1.4.4 or later (`engines` in its `package.json`). Where a host gives the `durable`
port, `createHarness` refuses an earlier Bun at once, before any database is opened, with an error
that says what RPH needs, what it runs on and that updating Bun mends it (`code` `bun_too_old`): in
Bun 1.4.0 to 1.4.3 `node:sqlite` leaves a database it has closed locked. A host
with no `durable` port, every agent on a seat in memory, is not held to it.

A host that reads guidance parts of its own (the answers of its tools, the layouts of its views) for
an agent words them as RPH words the agent's own ([files.md](files.md), a definition's own
wording) by these three, never by a rule of its own. It looks for the definition's own file under
the name `ownName(definition, name)` (`.prompts/<definition>/<name>.md`) at any level, as it looks
for the general file, each the nearest in force; `wordingOf(general, own)` says whether the agent is
worded by the general file, by its own whole (a template, or a part of lines with no general part
of lines), or by its own lines over the general ones, which `mergedLineSet` gives: each line its own
file has, each other the general file's, the general lines first in their order. A line is filled
with its own file's header.

A host that lists what a definition is given (`given:`) names an item written `first:<item>`, given
on a standing session's first stretch alone, by `firstOff(item)`, the item without `FIRST_MARK`, as
RPH finds it; and an item written `at-hand:<item>` (alone or after `first:`), given at hand, by
`marksOff(item)`, the item without `FIRST_MARK` or `AT_HAND_MARK`; never by a rule of its own.

## The contract and how it changes

The contract is frozen. It changes only with the lead's sign-off and with both hosts' suites passing the
kit; each change and its sign-off are recorded, with the date, in the project's build files, which are kept
outside this repository. Each member's own comment in `src/contract/`
is its exact duty; this page is the map.

## Build identity

At packaging time, import `buildIdentity` from `rp-harness/contract`. Pass a `BuildProvenance`
with the expected five-part `version`, `type` (alpha, beta, rc or stable), full lowercase Git
`commit` from the locked pin, published `tag` and its independently verified peeled `tagCommit`.
Verify the installed tree against that commit before loading the contract. Bun's short install
marker alone cannot establish the full commit.

The function checks the installed package's VERSION, manifest, names.json, newest changelog
heading and Bun marker against that provenance. The tag is `v<version>-<type>` for prereleases
and `v<version>` for stable builds. A mismatch throws. For a local checkout or an unverified
installation, omit the identity.

Embed the returned frozen `BuildIdentity` in the host. It contains `version`, `type`, `commit`,
`tag`, `series`, `release` and `build`. Build names start at one in each release and wrap after
the final name. Patches retain their build's name. The running host needs only this value.

## The ports

Every member names the user it acts for (`Scope`, `RunScope` or `UserScope`) and works on his data
alone. A scope names a user, a chat, a session and, in a turn, the turn; a job of no chat names only
the user and its session.

| Port | Members | What it must do |
|---|---|---|
| `files` (`FilesPort`) | `layers`, `places`, `read`, `readBytes`, `find`, `write`, `watch`, `moved`, `carried` (last three optional) | The agents' file tree (§5): the levels farthest first (shipped, global, character, chat), each with its mount, its folders of each kind (`profiles` at the global level for `.profiles/<slug>/` among them) and its config file; `moved(scope)` and `carried(scope)` returning the move records and carried `config.yml` per-agent/profile keys the host has recorded (`DefinitionsApi.unread`); the chat's places (notes, session, turn folders), and the folders an agent of the scope may write in (`writable`): the notes and the turn's own folders, and for a scope that names no turn (a job's run) its session's `scratch/` where the host gives it, which is where the pieces of a job's task share their notes (a host that gives no such place leaves them to work each alone; the kit takes either). Asked for an agent (`places(scope, agent)`), a host may give that agent a folder of its own that lasts (`own`, listed in `writable` too, which the agent's writes there must be taken in; the folder host gives `workspace/agents/<definition>/`), which the agent's opening names where it holds a file tool (`.prompts/own-folder.md`), and may name the only folders of the chat's level that agent's file tools reach (`reads`): RPH's file tools then read, list, glob, search and write nothing else at the chat's level, while the other levels stay in reach. It may instead, or as well, name folders of the chat's level the agent's file tools do not reach (`unreached`, each ending in "/"): a folder another agent keeps private (RPE keeps a character's own folder from every agent but that character's), which no read, find, grep or write of the agent's reaches, and which a listing above it shows only as there, with nothing of what it holds; the rest of the chat's level, its root files among it, stays in reach. A refusal of one says the path is outside what the agent can see, and nothing of what is in it. A host still refuses a write there by its own rule (`writable`); `unreached` is what the agent's file tools do not try. A file RPH keeps for an agent in the turn's folder (a clipped answer's whole, a task's answers) is named to it only where its reach takes the file in; where it does not, the clipped line says how much was shown and left out and names nowhere, a task's receipts hold each piece's whole answer, and the file is kept either way. A host that gives none of them works as before. Reads by line range with a hash, and reads a file's bytes exactly as they are, whole or a span of them (`readBytes`); finds by list, glob or pattern, saying where it stopped; writes held to where each writer may write, every agent's write in a turn recorded against the turn so a swipe or delete puts it back. An agent's `file_read` reads a file by its bytes, whole, once for each call, and its `file_write` makes or replaces a file whole (`write`, of the text Pi's `edit` or `write` made of it), appends to it or deletes it, each as the calling agent: both through an environment of Pi's made for the call on this port, so that every right the port holds holds for Pi's own file tools. A scope that names only the user sees the shipped and global levels, and writes nothing but the global config by the owner's own press. `SHIPPED_GUIDANCE` is the shipped level. `watch` watches files of the view as Pi's environment watches them (`WatchTarget`, `FileChange`, `FileWatcher`, every path a path of the view), [below](#watching-the-files). |
| `chat` (`ChatPort`) | `info`, `read`, `position`, `search`, `line` and `source` (optional) | The chat's active path: read by position, hidden messages marked and their text withheld unless the chat lets agents read them, summarized ones marked, and, where the host keeps a choice of whose messages are the story, those it leaves out marked `story: false` (messages and hits alike); searched by words. The line of turns and the chat a branch came from ([Standing sessions and shared windows](#standing-sessions-and-shared-windows)). |
| `names` (`NamesPort`, optional) | `agent`, `played` (optional), `near` (optional), `canRead` (optional) | The fields that name an agent in the lines a person reads, progress lines among them, as the host names it in its own pages; what an agent's `plays` names, by the host's id and name (`user: true` where that person is the player, so no played-person session or speech stands in for the player), the names nearest to one it finds nobody for, and `canRead(scope, plays, target)` for whether a played person may hand a named host attachment on ([below](#standing-sessions-and-shared-windows)). |
| `lore` (`LorePort`) | `read`, `search`, `activated` | Entries of every source the chat is bound to, as the reading agent may know them; what activated for the turn's prompt. An entry may carry its `gist`, the line the host's own index keeps for it: `lore_read` gives it when an agent asks for an entry's gist, and says there is none where the host keeps none, and a lore entry's line in an agent's window names it. At each turn's start RPH reads the entries that activated as the lead reads them and keeps each one's text in the session's cache, in the file `keptLoreFile(id, text)` names; an entry whose text stands is not written again. An activated entry may say its text as the prompt carries it (`carried`), where the chat application's rendering differs from what an agent reads (a macro resolved, a secret worded otherwise): the lead's window finds the entry in the prompt by it, else by its text as read, and an entry found by neither is no thing of the window, so it cannot be let go. RPH never lets an entry go by itself: a turn starts with an entry let go only where the host names it in `TurnRequest.letGo`. |
| `prompt` (`PromptPort`) | `layout`, `map`, `saveMap`, `saveLocated` | The raw layout of the prompt the chat application assembled for the turn, and where prompt maps are kept. RPH finds the slices itself. |
| `tools` (`ToolsPort`) | `all`, `known` (optional) | The host's own tools, each with its family, tier, lane, schema and what runs it; one that runs a command or calls out names what it runs (`switchable`). A reading tool sets `reading: true` so its answers pass the door (`results.doorTokens`, `whole`, `into`); a tool governed by `permissions.yml` names its permission key in `right` (checked before declaration, `tool_search` and execution, and passed on `ctx.right`); a multi-lane writing tool may provide `lanes(args, ctx)` returning the `{ lane, args }[]` operations a call touches so each lane's Auto/Confirm/Never is resolved once and handed to `run` on `ctx.permissions`; `ctx.wakingWindow(name)` wakes writers of a shared window when a host tool posts into one. A tool that keeps its whole answer in a file of its own says where in its answer's `kept`, the path as agents see it: RPH then keeps no second copy, and names that file where it cuts the answer to fit and where a session carries it into later turns. A tool that takes a question hands what it read to a reader with `ctx.reader(question, sources)`, each source a `{name, text}`, and returns what comes back (the reader's answer, or the line that says why nobody answered, marked `error`); `ctx.reader` is absent where the caller can ask none, which a reader itself cannot. A host that gives some tools only to some kinds of run (a chat's, not a thread's or a job's of no chat) names every tool it gives any run in `known()`: a name an agent's definition lists that this run's `all` leaves out, but that `known` has (or that is one of RPH's own), is no fault, the agent holds the rest, and the log has it at debug alone; a name neither knows is warned as registered by nobody, as a misspelt one. Without `known`, every name `all` leaves out that is not RPH's own is warned so. |
| `searchers` (`Searcher[]`) | `name`, `search` | What `gap_check` searches besides the chat and lore (a host's records); none is a fine answer. |
| `stores` (`StoresPort`, optional) | `list`, `search`, `read` | Other stores `archive_search` reads: databanks, memory, summaries. |
| `web` (`WebSearchPort`, optional) | `enabled`, `search` | The web searcher; `web_search` says it is off until `enabled` is true. `search` may fail with a cause, which the harness passes on. Reject with an `Error` whose `cause` is one of: `{ kind: "status", status }` (the provider answered with that HTTP status), `{ kind: "page" }` (it answered with a web page where JSON was asked for), `{ kind: "late", seconds }` (no answer within that many seconds), `{ kind: "unreachable" }` (no server was reached), `{ kind: "moved" }` (it answered with a redirect), or `{ kind: "other", words }` (anything else, in the host's own words). The agent that searched is told the cause, and the harness logs it at warn. An error with no such cause is passed on as `other` with its message, so a host never puts a key or an address that holds one into an error it lets through. |
| `facts` (`FactsPort`) | `defs`, `read` | Named facts of the moment the rules test and the briefing shows, read as of the scope's turn and for the agent they are read for (a rule due for it, the lead's briefing), so a fact of what an agent can put right counts that agent's own. |
| `models` (`ModelsPort`) | `loadConnections`, `saveConnections`, `loadSecrets`, `saveSecrets` | Storage for each user's connections document and secrets document, whole, never another user's. Keys are never in the connections, never in the file tree, a transcript or a page. |
| `store` (`StorePort`) | `get`, `set`, `update`, `delete`, `list`, `jobs` | Small durable JSON per user under keys, and the job records (`jobs`: `get`, `set`, `list` a page at a time, `prune`, and `delete`, which takes out one job's record whole where a forget takes the job, and passes over one it does not have). Every key RPH gives you holds the contract's rule (segments of letters, digits, `.`, `_` and `-`) whatever your ids are: an id of yours that is such a segment (not `.`, `..`, or one that starts with `x--`) is written as itself, and any other as `x--` and the hex of its UTF-8, so your chats' and sessions' ids need follow no rule. |
| `trace` (`TracePort`) | `event`, `delta`, `flush` | Everything RPH does, as records in order; streamed text as deltas; `flush` waits for them to be written. Each agent's start says what its calls are for (`operation`: a lead's turn, a sub-agent, a piece of a task, the writer, a job, a compaction and the save before it, a judge, a tag check, a reader, a warm read), the purpose it was started for (`for`), each item it was handed with its size and who chose it (`sent`), its model's API (`api`), and, where the host gives the `durable` port, whether its work went on after RPH started again (`resumed`); each call's start, its request by part (`parts`, which add up to the whole request: the opening block, the tools, the frame, the chat's prompt by the host's own kinds, what the session carries, the briefing by the host's blocks, each item given by name, the brief, and the agent's own work: what it said and thought, its calls and their results by tool, rules' texts, reminders, a compaction's summary) and how long since the agent's last request ended (`sinceLast`); each call's end, what it asked of the provider's cache and whether it read nothing of a front the agent had sent before, and why (`cache`); a `window` record, what an agent did to its own window; a `reply_part` record, each part of the turn's reply draft written, written again or mended, by whom, under which call and in which file of the turn's folder (a release of the draft names its parts, `Release.parts`); and a `workflow` record, each workflow an agent chose with the `workflow` tool and each phase of it the agent marked as it entered it (`by: "chosen"`, a phase with the skills it gave whole), and each workflow the lead's briefing was handed for the turn's situations (`by: "situation"`, with those that hold it). A run that went on after RPH started again has a `resumed` record (`after: "restart"`) naming the agents whose work went on. A warm read of an agent's request comes as work of its own under the handle `<agent>-warm`, its parent that agent: a start with the operation `warm`, one call with what the read used, and its end; `warm_unmade` says once a session that an agent's requests cannot be read so. A host keeping calls of its own deduplicates made-up ends after a crash by `(run, agent.id, call)`: when a cut run is made up after a restart, a cut call emits `call_failed` with `failure: "restarted"` and any already-ended call missing from the day book is re-emitted as `call_ended` under the dead run's own `run` id; picture draws and warm reads lack per-call identities in Pi's ledger and are not made up after a kill, and telemetry spans in the dead process's final unsent buffer stay lost. A host keeps every member as it keeps the rest; one that reads none of them works as before. |
| `events` (`TurnEvents`) | `intent`, `attachments`, `consent`, `gapCheck`, `dropStaged`, `ruleFired`, `suggestion`, `released`, `partReleased` (optional), `ended`, `settled` (optional), `job`, `picture` (optional), `forgotten` (optional) | What RPH tells the host as a turn runs: the lead's intent record, what a sub-agent is given (the host gives its own views' text; the moment names the purpose it was started for, marks a preview, whose list the host gives text for and keeps no record of, and, where the agent whose call named items plays a character, names that character in `handedBy`: the host then gives the call's names, those `from: "delegate"`, only where they are that character's own to hold), a consent grant, a gap check's results, an agent's writes to drop, a rule that fired, a suggestion to file, the reply released (or `partReleased` as parts go out one by one under `reply.releaseParts`), the lead's run over (`ended`), `settled` once all work tagged with the turn (including post-release housekeeping and standing pieces) has ended, a job's change, `picture` when `picture_draw` saves an image; and that a forget took sessions and jobs of a chat (`forgotten`, with their ids and the `folders` and `files` of the tree it names): the host takes out of its own keeping every record of them it was told or traced and the records of the turns they played (not a turn's records a session that stays wrote), and removes exactly those folders and files. It is told again where a forget a kill cut off is finished, so what is already gone is passed over. Without it the host keeps what it was told. |
| `approvals` (`ApprovalsPort`, optional) | `permission`, `asked`, `settled` | The user's Auto, Confirm or Never per lane, and his durable word on a Confirm (`ApprovalsApi`: `harness.approvals.answer(user, id, answer)`). Without it every lane is Auto. `asked(scope, ask)` returns an immediate `ApprovalAnswer` where no question is put to a page, or records the question idempotently under `ask.id` and returns `undefined` so the call sleeps durably in Pi Durable across restarts; `settled(scope, id, how)` tells the host when the question was answered or taken down (`stopped` or `ended`). |
| `switches` (`SwitchesPort`, optional) | `state` | Whether each thing that runs a command or calls out (a hook, a rule's command, a command or HTTP tool, an MCP server, an MCP sign-in origin `mcp-sign-in`, a connection whose key was given for another place, code mode) is `on`, `off` or `waiting` for the user, asked by kind, name and exactly what it runs. Only the server's operator switches; a thing just written or changed waits. Without it, all are off. Code mode is one thing for each user, `{ kind: "code-mode", name: "codemode", target: "scripts" }` (`CODEMODE_SWITCH`), whatever agent asks for it: until it is `on`, no agent is given the tool, no sandbox is made, and a file that names it has a problem that says whether it waits or was switched off. Switched off in the middle of a turn, the next call of it is refused at the gate, and the next turn is told it was switched off. |
| `durable` (`DurablePort`, optional) | `file`, `earlier`, `earlierSessions`, `readOnly` (optional) | `file({user, chat})`: the absolute path of a chat's one database, in a folder of the chat's own, the same every time it is asked; `file({user, session})` that of a job or a talk of no chat. With it, RPH runs its agents on pi durable, each run stored as it goes and going on after RPH starts again; a chat's database holds every conversation of the chat (its scenes' sessions, its standing sessions, every agent's run, its talks and its jobs) and each session's Pi record (`rph.session`, `rph.cache`, and conversation entries — no `.jsonl` session files are written). `earlier({user, chat?, session})`: where an earlier build kept the database of that root session (the path `file` answered for it then), and `earlierSessions({user, chat})`: the root sessions of the chat that have such a database where it lies. At the chat's first open RPH carries each earlier database into the chat's database through a copy it makes and removes; the earlier files are only read, never changed or removed, and `harness.sessions.earlier` says what became of each. A session an earlier build kept in its `.jsonl` file is read from that file and continued in Pi's record; the `.jsonl` file is never modified or deleted. `readOnly: true`, for a host that only looks: every database is opened to read alone, nothing is made or written, and one not carried yet is said so (`seat_carry_pending`). `harness.sessions` marks a session `live` while something works on its chat's database, which a prune must leave. Without the port, every agent and session runs on an in-memory seat for the life of the harness instance and keeps no session past its close. |
| `clock`, `log`, `jobBound` (optional), `telemetry` (optional) | | Time and timers (a test gives the rig's clock), the host's log, an optional concurrency bound by job purpose (`jobBound(scope, purpose)`), and an optional Pi `TelemetryContext` (without one, RPH keeps a bounded `.telemetry` store beside each database, read via `harness.telemetry(scope)`, with zero prompt or provider-word text). Bundled hosts pass `{ codemode: { module, worker }, pictures: { module, worker } }` to `createHarness(env, options)` so worker scripts resolve beside the bundle. |

### Restricted world record writes

A folder definition can set `records.world` to `"merge"` in `permissions.yml`.
Register `right: "records.world"` and `rightStates: ["merge"]` together only on
host tools that can enforce this restriction. Other tools requiring that right
stay closed. Tool manifests and call arguments cannot opt in.

Check `ctx.right` in both `lanes` and `run`. For `"merge"`, validate the entire
batch before preview and again before making changes. Reject the batch if any
operation falls outside the permitted merge. Fail closed on missing or unknown
rights. Lane approvals still apply. Existing `"yes"`, `"no"` and whole-file
rules are unchanged.

RPH checks the current definition and host registration before preview and
again at execution. Keep `tools.all(scope)` current. A waiting call keeps its
original preview and lane settings only for the same caller, purpose, grant
and effective arguments. Even a change from `"merge"` to `"yes"` requires a
new call. If a before-tool hook changes the effective arguments, submit the
revised operation as a new call for its own preview and authorization.

RPH refuses a world write if it cannot verify the original authorization,
including a pending approval from a version without this check. A host write
that has begun execution cannot use that approval to run again after parking.
Check the outcome of the original operation before authorizing another.

## A host's files on Pi's environment

Every file a host's ports read or write is a call of Pi's environment (Pi Durable's `ExecutionEnv`),
so that the host moves to another machine with the environment it is given and nothing else. The
folder host's ports are built this way, and any host may build its own on the same means from
`rp-harness/helpers`:

- `machineEnv({ cwd?, watch? })` creates Pi's `NodeExecutionEnv`. Commands run in `cwd`. On macOS
  it defaults to polling because opening and closing native watches can block the calling thread.
  Elsewhere Pi chooses the mode. Set `watch.mode` to `"native"` or `"polling"` to override the choice.
  Pi's `watch.maxDirectories` and `watch.pollIntervalMs` apply in the usual way.
- `hostDisk(env, { flushFolders })`: what a file port does on the disk through `env`, each step a
  call of Pi's. Every path is absolute; a failure throws Pi's `FileError` with the system's own words
  and its error as `cause`.
  - `look(root, parts)` walks a path below `root` with no link followed, each part looked at itself:
    a file (with Pi's `FileInfo` of it), a folder, nothing, or a link at one of its parts.
    `folderIdentity(path)` is a folder's identity on its disk (`FileInfo.dev` and `ino`), which
    tells a folder from another whatever spelling of its path names it.
  - `info`, `bytes`, `text` and `list` read; `opened(path)` reads a file through the file it opened
    and gives that file's `FileInfo` with the bytes, `other` where a link or a folder stands at the
    path. Compare it with what a look found (`sameFile`) to know the bytes are of that file: a link
    swapped in between the look and the read is then refused, not read through.
  - `replace(path, data, mode?)` writes a file whole (beside it, flushed, renamed over it, its folder
    flushed where `flushFolders` is on), so a reader meets the old file or the new one and never half
    of either. It is made with the mode asked, `0o644` where none is, less the process's mask.
    `append` adds to a file's end, `remove` removes one, `removeFolder` removes a folder and
    everything in it (Pi's `remove`, recursive; in no file's turn), `folder(path, mode?)` makes a
    folder and those above it (`mode` for each it makes) and `mode(path, mode)` sets the mode of what
    exists (a secrets folder made before by another hand is made its owner's alone so).
  - `one(path, change)` and `inOrder(work)` keep the order of a host's changes ([below](#the-order-of-a-hosts-writes)).
  - `watch(targets, onChange)` is Pi's watch over these targets.

`runKitEnv(name, make)` ([the kit](#checking-a-host-the-kit)) runs Pi's own conformance cases on the
environment a host's files stand on; the folder host runs them on `machineEnv`.

### The order of a host's writes

What a host is asked to change in one file is done in the order it was asked, whichever of its
ports was asked and whatever spelling of the path each names. Pi's own queue of a file's changes
(`withFileMutationQueue`, the one its `write` and `edit` tools take turns in) runs the calls on one
file in the order their paths resolve on the disk, not the order they were made, and a port that
finds its file first (a user's folder, a chat's, a path through the view) takes its own time before
it gets there; either lets a change asked later run first. `hostDisk` keeps the order:

- `one(path, change)` takes the change's place as it is called, and runs it in its file's turn: after
  every change of that file asked before it, and before every change asked after it. A change of one
  file never waits for a change of another; it waits only for the places asked before it to take
  their turns, which they do as soon as they know their files.
- `inOrder(work)` is for a port that finds its files before it changes them. It takes the place as
  it is called; `work(place)` finds the files and then takes their turns with `place.one(path,
  change)`, or with `place.turns(paths)` for a change of several files, each turn run once with
  `turn.run(change)`. The place is left, and any turn it took and did not run given up, when the work
  ends. The work awaits nothing that is itself a change asked after it (a write through `one` of
  another file, say): that change waits for this place, and the two would wait on each other.
- `replace`, `append` and `remove` are made inside a turn, never on their own.

A host built on `HostDisk` therefore calls `one` or `inOrder` at the very start of each member of a
port that changes a file, before its first `await`, and makes every change of the file inside the
turn it is given. A member that awaits anything first (a lookup of its user's folder, a check of the
path) and only then calls `one` loses the order the caller asked in.

### Watching the files

A host that gives `FilesPort.watch` lets RPH watch the files guidance is loaded from, so that an
agent's check before each request reads them again only where a file changed (`files.watch`,
[settings.md](settings.md)). RPH keeps one watch for each user over the levels every chat shares and
one for each chat over its own, over the levels' guidance folders and the files pinned for its
agents; a watch is dropped after `files.watchIdleSeconds` with no run of its chat. A watch is whole
from the moment the host gives it until it reports lost events (`overflow`) or stops (`failed`);
from then RPH reads every file again before each request, as it does where the host gives no watch,
until a watch stands again. A watch that can only poll is stopped unless `files.watchPolling` is on.

Every write through the files port is known to RPH as it answers, so another agent's next request
has it without waiting on the watch. When a watch stands, RPH learns of external changes when Pi
reports them. Native events settle before the rescan. Polling compares snapshots every two seconds
by default and can miss a change undone between snapshots. A request before the report can still
use the previous contents.

## What a host calls

- `harness.answer(request, sink, signal)`: one turn. The request names the scope with its turn, the
  turn it follows (`parent`), its kind (`new`, `swipe`, `regenerate`, `continue`, `impersonate`), the
  lead's definition, the assembled prompt, the host's briefing blocks, what the session carries
  (`carry`), what happened since the last turn, the situations it names beside the turn's kind and
  what happened since (`situations`: names of its own, such as RPE's `group`, `request`, `prefill`,
  `no-premise`, `base-older` and `growth`, matched as those are against the config's `stack.added`, an
  always-on rule's `turns:` and a workflow's `situations:`), and the names of the lead's window the turn starts
  with already let go (`letGo`: `lore:<id>`, `briefing:<block>` and the rest, each one line from the
  lead's first request until it brings it back). The reply streams to the sink (`content`, with
  `progress` lines apart) and ends with `finish` or `error`. Give the prompt to the prompt port first.
- `harness.models.pass(user, request, sink, signal)`: a request that is no turn, passed through to
  the user's connection, its answer streamed to the sink. A call that failed before any of its
  answer came is made again as `calls.*` says. An answer its provider cut to fit (a stop at its
  length with no text or tool call written, thinking alone being none, the request past the model's window) is no answer: the sink is told
  `error` with the code `provider` and `failure: "too-long"`, with no `detail` (the provider gave no
  words) and never `finish`. Every `provider` error names in `failure` the kind of failure the
  layer judged its last try to have ended in, as the trace's `call_failed` names it for an agent's
  call; word it for your user in your own files by that kind, beside the provider's own words in
  `detail` where there are any. `detail` is absent wherever there are no words.
- `harness.turnLeft(scope)` when a turn leaves the path (a swipe, a delete, or a turn you dropped
  because it kept nothing); `harness.turnShown(scope)` when an earlier attempt is shown again.
- **A turn that ended unfinished** (failed after its tries, stopped, at one of the turn's limits, or
  cut off by a restart) with no reply released is kept to go on with, while `resume.turns` is on:
  keep its attempt on the path rather than dropping it. `harness.resumable(scope)` gives it
  (`ResumableTurn`: why it ended, its error or limit, when, its calls and spend, the reply shown,
  its lead's connection, model and effort, its lead's whole answers as points to go back to, and
  `whole`: false where its work comes back from the session file, without its thinking), or nothing.
  Show Resume on it, with the connection, model, effort, point and more of the turn's limits to
  choose; go on with `harness.answer` as for the turn, its request carrying `resume`
  (`ResumeOptions`; `shown: "keep"` goes on from the break of a reply already shown, where your
  writer adds to its message: everything the run sends your sink follows what was shown, never
  repeating it, and an unsent reply draft is not sent over it). The outcome says `resumed` (`from`:
  `shown` under keep with something shown, `draft` where the run went on from an unsent draft; `draft`: the parts of a draft the run ended without
  sending, kept in the turn's folder), and the run's first trace record,
  `run_started`, says `resumes` (why the run it goes on with had stopped, and the call it goes back
  to where one was named); a resume that cannot be gone on with
  ends `failed` with `code: "resume"` and why (`resume`). The session's next run, `turnLeft` and
  `turnShown` of its turn, and `resume.keepHours` let it go; nothing is deleted.
- `harness.talk(scope, agent, message, sink, signal, options)`, there only where you give the `durable` port:
  the user's message to the agent `agent` names, outside any turn (the Assistant). `scope.session`
  is the thread, an id you pick; its first message opens it as a talk session, which stays open. A
  thread of a chat (`{user, chat, session}`) reads every level of that chat; a thread of no chat
  (`{user, session}`, for a world built before any chat exists) is the user's own, as a job of no
  chat is: it reads the shipped and global levels, and its database is the one your port names for
  `{user, session}`. Each message that finds the agent idle is a run of its own (`what: "talk"` in
  the live view, `run_started` with `run: "talk"`), with the limits of a job's run, and the agent's
  answer and thinking stream to the sink as they are written and end with `finish` or `error`. The
  thread keeps the agent's work in its database, so the next message goes on from it, after a
  restart too. A message to a thread whose agent is at work joins that work as `talk.whileBusy`
  says (`steer`: at its next call; `follow-up`: once it would end), and the call settles once it is
  stored; its answer is part of the answer the running message's sink gets. One the work ended
  before taking becomes a run of its own, answered to its own sink. A run a restart cut off is ended
  when the thread's database is next opened; the thread takes its next message.
  Pass `options.stored` to know when this message is safe across a restart. It is called once after
  storage succeeds, even on a busy thread, never if storage fails. It does not mean the agent has
  answered. A call that started a run still settles when that run ends.
- `harness.talks`, there whenever `talk` is: the Assistant page's ways in.
  - `list(user, {chat})` gives a page of the user's threads of that chat, or of no chat
    (`chat: null`), newest opened first, `talk.page` of them unless `limit` says otherwise, from
    `after`. Each `TalkView` says its agent, when it opened and was last at work, whether it is
    closed, its first line, and `run` while a run of it goes on in this process. Follow that run in
    `live`; you need no sink for it.
  - `get(scope)` gives one thread.
  - `read(scope, {before, limit})` gives a page of its entries, oldest first, the newest
    `talk.entriesPage` of them unless `limit` says otherwise. The entries are: the user's messages,
    one given while the agent worked marked `steer` or `followUp`, each where the work took it; the
    agent's answers with their thinking, `error` where one failed or was stopped; and each tool call
    with its arguments and its answer, `error` where it failed or was cut off. They are read from
    the work the thread's database keeps, not from the session's lines, so every word the agent
    thought and every argument is there.
  - Every message the user sends is an entry, whatever its run does: it is stored in the thread
    before its run starts. What the user said last that nothing of the agent's followed is marked
    `unanswered` while no run of the thread goes on (it was stopped before its first call, or its run
    failed or reached a limit first). The thread's next message's run takes it first, with it in
    view. A run that ends without taking a message given while it worked (at a limit, or as it ended)
    is followed by a run of its own for it, answered to that message's sink; a run that was stopped
    or failed is not.
  - `stop(scope)` stops the thread's run and waits for it to end. It needs no signal, so it works
    after a restart too: it answers true where a run went on, or where a restart cut one off and
    nothing has run in the thread since. A message sent while a stop is under way is not taken by
    the run being stopped: it runs on its own once that run has ended.
  - `close(scope)` closes the thread, its session too, as the owner's close does. It stays listed,
    and its next message opens it again. A run going on goes on: the view says `closed` at once and
    names the run until it ends, and the run's answer is the thread's last entry, as it would be
    open. Stop it first where closing should end it.
  - The agent the owner talks with may call the owner's members below (`OWNER_ONLY`) on his word in
    a talk, through the tools you give it: that is his press.
- The pages' ways in: `jobs` (with `owe` and `JobView.owed` for work owed after a turn), `sessions`
  (`sceneClosed` for named scene past, `releasePoint` and `beginAt` alongside `TurnRequest.beginAt` and
  `windows.carry` for sub-turn swipe carry), `rules`, `live` (whose `pause`, `letGo`, `pauseSession`,
  `letGoSession`, `stopSession`, `pauseTurn`, `letGoTurn`, `stopTurn`, `pauseJob` and `letGoJob` return
  promises), `approvals` (`answer`), `watches` ([below](#watches-transcripts-task-graph-and-finished-run-records-harnesswatches)),
  `telemetry`, `usage` (a run's calls and tokens by agent
  and by operation, a day's spend of every agent, or `day(user, "jobs")` of the jobs alone),
  `definitions` (each definition resolved by `RunAs` scenario and purpose, with its tier, lane, permissions and the families out of its reach; `generalRuns` where an unsectioned key served a scenario; `unread` for uncarried `config.yml` keys; `compare` and `compareAll` for laid-context carry verification; `skills(scope)`:
  how each skill stands before each definition's agents, its mode, what decides it, the rules that put
  it before them and the workflows' phases that give it, for the Agents page's grid; `workflows(scope)`,
  each workflow in force; `handed(scope, agent)`, what an agent is handed before it does anything, part
  by part with each part's characters and tokens, its tools against `tools.fixedTokens`, and for a lead
  whose session is open what its kept block comes to), `models`, `promptMap`, `external` (everything that waits to be switched on, plus `external.signIn(user)` for MCP OAuth 2.1 + PKCE; code mode once for each file that names it, as `code-mode codemode scripts`),
  `parts`, `problems` (every problem RPH finds in the files it reads, a
  hooks file that does not parse among them), `rebuildRequest` (a kept call's messages, each naming
  the file of the turn's folder it points into). The members on `OWNER_ONLY` (from
  `rp-harness/helpers`) are called only from the owner's own presses, or by the agent the owner
  talks with, on his word in a talk.
  A stack's parts (`StackPart.kind`) include `workflows`, the index of workflows in the opening of an
  agent whose fixed list holds `workflow`, and `workflow`, one the briefing is handed for the
  situations its part names; a skill's mode may be `brief` (`SkillMode`); `DEFINITION_FIELDS` (from
  `rp-harness/helpers`) names `tier` and `lane`. The files port gives `workflows` a folder at each
  level (`GuidanceKind`).
- `harness.kept()`: what RPH keeps in memory now that can grow with play, each by its name in plain
  words (turns being answered, runs going on, session files held with their characters, the sessions'
  opening blocks and rule memories, live listeners and the items waiting for them, jobs), for a
  host's page of what its process holds.
- **At start,** list each user's jobs (`harness.jobs.list({ user })`): a job a restart cut off goes
  on where the host gives the `durable` port and `durable.resumeJobs` is on, and is otherwise kept as
  interrupted and told; one that only waited is queued again, and one that was asking still asks,
  its question kept, with no call until it is answered. Either way its `usage` and `counted` are put
  right from RPH's own record of the job's spend (`jobs/spent/<job>` in your store, `docs/files.md`),
  where the restart came between the two writes of its last call. A host that removes a job's
  record by its own means removes `jobs/spent/<job>` with it, or forgets the job through the
  harness, which removes both. A job started with
  `JobStart.afterRestart: "interrupted"` (for a host whose own record of it does not outlast the
  process) is always kept as interrupted, with Resume, and nothing of it runs. A job that failed or
  was cancelled can be gone on with too (`harness.jobs.resume(user, id, options)`, its points from
  `harness.jobs.resumable(user, id)`), beside Again. Every other run a restart cut off (a turn's, a
  talk's) is ended when its database is next opened, and logged; a turn's is kept to go on with.
- **One process to a chat's database.** A chat's database is held by the process that writes it: a
  second process that writes waits for it `durable.readerWaitMs`, then is refused with an error whose
  `code` is `seat_held` (`SeatHeld`), whose words say so, to show the user; a process that only reads
  holds it for the read alone. A host that only looks gives a port with `readOnly: true`, which
  makes and writes nothing. A session whose database is open in the process is `live` until it
  closes (after `durable.idleSeconds` with nothing at work, or at `harness.close()`); prune a
  session's folder only while it is not live.
- **Backups: copy a store through RPH,** never the file itself. A chat's database is held
  exclusively while its seat is open, so a copy of the file, a `VACUUM INTO` of your own or any
  connection of yours fails with "database is locked", in your own process too.
  `harness.sessions.copyStore({user, chat}, to)` writes a consistent copy of the chat's database to
  `to`, a path you name in a folder that already exists, where nothing is yet (`{user, session}`:
  a job's or a talk's of no chat; `{user, chat?, session, earlier: true}`: an earlier build's
  database of that root session, copied as it is and never written). It answers
  `{copied: true, bytes}`, or `{copied: false, reason: "none"}` for a store that is not there (none is
  made for it) and for every store when you give no `durable` port.
  - The copy is a plain SQLite database with no `-wal` beside it. It holds every commit made before
    the copy began, and a harness over it reads the session as it stood.
  - Where the process holds the store open, the copy goes through that connection, between two of
    its commits: a commit under way finishes first, a run's next commit waits while the copy is
    written (about as long as reading the store once), and no commit is torn.
  - Where nothing holds the store, the file is opened for the copy alone, and a turn that starts
    meanwhile waits for the copy to end.
  - A store another process holds cannot be copied from outside it: the call is refused with
    `seat_held`. Ask the process that holds it to make the copy.
- **An earlier build's databases:** `harness.sessions.earlier(user, chat)` lists each root session an
  earlier build kept a database of (`EarlierStore`: its path, its size, the sessions and standing keys
  it held) and what became of it: carried (and when, carried in part where an earlier build wrote to
  it again after, and the chat its lines name where that is another, `namedChat`, told and not acted
  on), not yet and why (its code and data, tried again once it changes and at each start), a
  duplicate of another database of the same session (`duplicate: {of, written}`: carried once, ever;
  the other is left as it lies), or forgotten. It opens the chat's database, which carries what is not
  carried yet. The earlier files are the host's to remove or keep: RPH never changes them.
- **Forgetting a session** (the owner's press): `harness.sessions.forget(scope, {plan: true})` answers
  what a forget would take, and `harness.sessions.forget(scope)` takes it (`ForgetView`): the session,
  the sessions whose root it is and every job any of them started, however deep, out of the chat's
  database, which is rewritten whole so no page keeps a word of it (`rewrite`, or `unfolded` where that
  could not be made yet); what RPH kept of them in the host's store (including `jobs/spent/<job>` for every forgotten job; spend in the day and run books stays); and `earlier`, the
  paths of their earlier builds' databases, recorded as forgotten and never carried again. It names
  the tree's `folders` to remove whole (only one every file of which is what it takes) and `files` to
  remove one by one (what it takes in folders that stay, by who wrote it as RPH's records say), and
  gives as `unattributed` the folders that may still hold some of it that it cannot be sure of; a
  host removes exactly the folders and files named, and tells the user of the others. What a session
  that stays wrote or shares stays. Refused while anything of the chat works (`working`, with the
  sessions and jobs at work), where another process holds the chat's database (`held`), or where the
  database could not take the removal (`unwritten`, with the failure's own words; `kept` where the
  forget stands and is finished at the chat's next open). `harness.sessions.compactStore(user, chat)`
  rewrites the chat's database whole, giving back the room forgets left.
- **At shutdown,** `harness.close()`: a turn's, a talk's and a standing session's run that is at work
  on a database is left where it stands, as a restart leaves it, never stopped. Its model call is
  cut, its run is kept parked in the database, and the next start lists it (`live.waiting`,
  `resumable` with `parked: true`) and takes it up whole: the turn gone on with, the thread's next
  message, the session's next words. The model call the close or a restart cut is made again at once
  as the run is taken up, outside the retries and whatever their switches say; the trace says it as
  a `call_failed` of the kind `restarted`, and a turn's chat as its progress line `restarting`. A question its call waits on stays kept and is told again by
  the same id. The turn's caller and the talk's sink are told `closed`, never waited for to an
  answer. A run the owner stops while the close goes on stays stopped. A run on a seat in memory, or
  not yet at work, is stopped. A running or asking job goes on at the next start, as after a crash,
  where the host gives the `durable` port and `durable.resumeJobs` is on (its start not saying
  `afterRestart: "interrupted"`): its run is stopped where it stands, its database closed with its
  work in it, and its record left as it stood (`running`, or `asking` with its question, no
  `ended`), with no `job` event; the next start tells it `queued`, then `running`, and traces
  `resumed` with `after: "restart"`. Any other running job is kept as interrupted (`stoppedBy`
  `stopping`). A job that only waited is queued again at the next start.
  - **Nothing starts once the close has begun.** A turn asked then (`answer`) and a talk asked then
    (`talk`) start nothing and are told `closed`. `live.tell`, and `jobs.start`, `again`,
    `carryOn`, `resume`, `answer` and `tagCheck`, fail at once with `HarnessClosed` (from
    `rp-harness/helpers`, `code` `harness_closed`, `entry` the member's name). A read of the jobs
    takes up nothing a restart left. The owner's word to a question is answered `closed`. Tell the
    error by its code; its words are the user's `.prompts/harness-closed.md`.
  - **No database is held once `close()` has resolved,** and none is opened after it. A read that
    would open one fails with `HarnessClosed` (`entry` `database`); `talks.stop` and
    `live.stopSession` answer `false`. A read or a write of a database still under way when the
    close comes is waited for up to `durable.closeStepSeconds`; past that the database is closed
    under it, and the log says so.

## Watches, transcripts, task graph, and finished run records (`harness.watches`)

A host reads and follows Pi Durable's conversation views, live state, paginated fork-aware
transcripts, task graph, and RPH's durable run trace records through `harness.watches` without
importing `@earendil-works/pi-durable` or touching `transcripts/<definition>-<handle>.jsonl` by
filename. Every watch returns a `WatchSubscription` (`stop()` / `close()`) that detaches the
observer and releases the seat hold, and `harness.close()` stops all open watches before closing
seats.

- **`watchConversation(target, listener, options?)`**: attaches to Pi Durable's structural view
  (`ConversationViewSnapshot`: `conversation`, `entries`, `before`, `docs`), delivering the initial
  snapshot and every subsequent revision in order. Targets `{ user, chat?, session?, conversation }`
  or `{ user, chat?, session?, run, agent? }`, and accepts `window: { from?, min?, max? }`.
  Re-opening with `window: { from: lastEntryId + 1 }` resumes from SQLite without missing entries.
- **`watchLive(target, listener)`**: watches `docs["pi.live"]` (`ConversationLiveState`: `run`
  `inputs`/`turns`/`yield`/`afterRun`, `generation` `attempt`/`model`/`message` partial
  text/thinking/toolCalls/`retry`/`deferred`/`gate`, `tools` & `nestedTools` output/details,
  `compactions`/`compactionFailure`, `runFailure`). Emits immediately upon attach (including
  parked/recovering runs after a restart) and on every memory adoption, including deferred progress
  commits.
- **`transcript(target, query?)`**: reads fork-aware `Conversation.entries()` pages (`limit`,
  `cursor`, `order`: `"descending"` default or `"ascending"`, `minEntryId`, `maxEntryId`, `kinds`),
  addressed by `conversation` ID or `(run, agent?)`.
- **`watchTaskGraph(target, listener)`**: wraps Pi Durable's `observeTaskGraph` over `{ user, chat }`
  or `{ user, session }` (`TaskGraphSnapshot`: live `tasks` keyed by ID with `kind`,
  `conversationId`, `owner`, `background`, `abortRequested`, `state` including `waiting`/`sleeping`
  `until` & `signals`, `blocked`, and owned `conversations`). On `readOnly: true` when no database
  exists yet, emits `{ tasks: {} }`.
- **`runRecords(user, target, options?)`** and **`turnRecords(scope, options?)`**: read complete
  ordered `TraceRecord[]` from the seat's Pi Durable record (`rph.trace-run`,
  `rph.trace-turn`) in any process, including `durable.readOnly: true` after the writer closes.
  `turnRecords` returns every run belonging to or tagged with `scope.turn`. `traffic: true` (default)
  returns full `call_ended` text/thinking/`thinkingSummary`/`toolCalls.args`, `tool_started.args`, and
  `tool_ended.result`; `traffic: false` returns lightweight records with empty traffic fields
  matching `TurnTrace.kept`.
- **`watchTrace(filter, listener)`**: replays committed `TraceRecord`s matching `{ user, chat?,
  session?, turn?, run?, after? }` with `seq > (after?.[run] ?? 0)` in order, deduplicates cleanly
  against live `LiveHub` arrivals at the subscribe seam with zero drops or duplicates, and continues
  streaming live `event` and `delta` items under `LiveHub` backlog protection (`cut`).

Keep the order delivered. `seq` counts within a run, not across runs. Records from one writer
keep their order even when `at` goes backwards. Between writers, a timestamp alone does not
establish which happened first. Resume with the last `seq` of **each** `run`. After a
restart give the chat or root session: a user-only watch knows only the seats the process knows.

A live delivery can precede its durable write. Only committed records replay. A listener still
attached through `Harness.close()` can see an interrupted agent end as `failed` even when that
ending is absent after reopen. Read the committed work again before treating it as final.

Identify a helper by `(run, agent.id)`, not its definition, and its caller by `parent.run`,
`parent.agent` and `parent.call`. A helper's `agent_ended.status` is its own, not the caller's or
its siblings'. `call_ended.text` is what that call wrote; `tool_ended.result` is what the caller
got. Match `tool_started` and `tool_ended` by run, agent and `callId`. The tool and its arguments
can name the operation or party waited on; measure from the start's `at` to the end's `at` or,
while still open, to now on the same clock. A clock reversal, missing start, stripped argument,
gap or silence is not evidence of an idle agent or a zero-length wait.

Each new talk run has its own id. When it takes up parked work after a restart, the run-level
`resumed` (`run: "talk"`, `after: "restart"`) names the lead in `agents` and the run it took up
in `previousRun`. Follow these links back through repeated restarts for helpers already finished
or failed. An ordinary new message, even in the same thread, is not such a link.

Match `approval_asked` and `approval_answered` by `question` (`ApprovalAsk.id`), never by an
agent, call, tool or lane. An ask follows each successful `approvals.asked`, including one the
host answered immediately. After a restart the host may be told again: keep one question with
its first known start, not a new wait. Offer an answer only for an exact id still waiting in the
host. An older record without an id cannot identify a question.

Only `call_ended.thinkingSummary` carries a provider's explicit summary (Responses reasoning
items' non-redacted `summary_text`). Older records, other providers, stripped traffic and calls
without one may have none. Never substitute raw `thinking`, live deltas or replay data: they can
contain private reasoning. A summary is not evidence of completion.

### What `LiveApi` and `TraceRecord` carry beyond raw Pi `ConversationView` and `TaskGraph`

Pi's `ConversationView` + `TaskGraph` carry conversation entries, `pi.live` partial/tool/retry/gate
state, and live task nodes, so a host does not need a second feed for transcript rows or task waits.
`LiveApi` and `TraceRecord` (`watchTrace`) still exist and are kept intact only where the product
needs state that raw Pi views do not represent:

- **Pre-seat and cross-database visibility**: `carry` progress events emitted while migrating
  earlier-build SQLite databases before a seat conversation exists; `LiveApi.waiting(user, chat?)`
  reading `durable/runs` across closed databases without opening SQLite; and `LiveApi.running(user)`
  aggregating in-process runs with owner `held` state, standing `sessions`, and `CarryWait`/`HeldWait`.
- **Owner controls**: `pause`, `letGo`, `say`, `tell`, `pauseSession`, `letGoSession`,
  `stopSession`, `pauseTurn`, `letGoTurn`, `stopTurn`, `pauseJob`, and `letGoJob` (Pi watches are
  read-only observers).
- **Per-token streaming deltas**: `TraceDelta` events emitted as model tokens arrive, ahead of Pi's
  throttled `progressIntervalMs` deferred commits to `pi.live`.
- **Harness-level events (`TraceEvent`)**: `run_started`, `resumed`, `run_ended`, `agent_started`,
  `agent_ended`, `turn_settled`; rule evaluations (`rule_fired`, `rule_failed`, `rule_classified`,
  `rule_unclassified`, `rule_waiting`); window ledger accounting (`window` `sparedTokens`/`costTokens`);
  request part & cache diagnostics (`call_started.parts`, `call_ended.parts`/`cache`/`answerCost`,
  `call_fallback`, `connection_wait`, `connection_stand_in`, `effort_lowered`, `warm_judged`,
  `warm_unmade`, `warm_unjudged`); `picture_drawn`/`picture_kept`/`picture_failed`; `approval_*`,
  `hook`, `prompt_notices`, `workflow`, `limit`, `paused`/`resumed`/`said`, `released`, `reply_part`,
  `stretch_began`, `spoke`, `heard`, `window_changed`, and `job` lifecycle transitions.
- **Slow-reader protection**: `LiveHub` per-run `live.backlog` bounding and `{ type: "cut", behind }`
  notices, paired with `watchTrace({ after })` so dropped clients resume without stalling agent runs.

## Standing sessions and shared windows

A definition whose header says `standing: true` is a session of the chat that lives across turns, and
agents speak to such sessions and into shared windows ([files.md](files.md), Standing sessions,
Saying and listening, Shared windows). Everything here is optional to a host: one that gives none of
it runs as before, with no standing session and shared windows kept in its session folders.

What a host gives for them:

- **`durable`**, without which there are no standing sessions. Each is a root session of its own,
  `st-<key>` (`st-gm`, `st-character-c-12`), kept in its chat's database with the chat's other
  sessions. Hold a session id to your own length; a definition's name and a
  character's id stay well inside one of 128.
- **`ChatPort.line(scope, turns)`**: for each turn, its place on the line `scope.turn` stands on (the
  turns it was made after, oldest first, from 0, and itself), or on the chat's line at its head where
  the scope names no turn; null where it is not on it. A session goes on from its work as it stands on
  that line, so a swipe takes back what it lived in the swiped attempt, and a scene's or the chat's
  window is read as that line stands. Without it every turn stands, in the order RPH first met it.
- **`ChatPort.source(scope)`**: the chat this one was branched from, none for a chat made new. A
  branch's session begins at its first words as a copy of the nearest source chat's database, the
  line keeping out what came after the branch point.
- **`NamesPort.played(scope, plays, definition?)`**: what an agent's `plays` names (a name or an id),
  a character or a group you keep: your id for it and its name, none where you know none. It is told
  the definition that asks, so a group named as a person is named is not taken for that person. A
  session of a definition that plays someone is keyed `<definition>:<id>`; without the port, or where
  it finds nobody, the call starts an agent of its own.
- `near(scope, definition, name)`, optional: the names the host holds for that definition that are
  nearest to a name `played` found nobody for, nearest first. The harness asks it only then, and puts
  them in its answer to whoever named nobody. A host without it is answered with no names.
- **`Places.windows`**: the folder of the chat's own shared windows, ending in `/`, which RPH writes
  as itself (`by: "harness"`). Without it they are kept in the session's folder.
- **`AttachMoment.stretch`**, told to `events.attachments` for a stretch's items: its key, whether it
  is the session's first, and the turn and time of the stretch its work goes on from, so a view can
  give what is new since.
- **`ContextBlock.adds`**: a view that gives what is new since (what reached a character since its
  last stretch) marks its block `adds: true`. A standing session then keeps every copy it was handed
  under that name where it was laid, the newest as `given:<name>` and each earlier one as a thing of
  its own, `earlier:<n>:given:<name>`. A block without it is a state: a newer copy takes the place of
  the one before.
- The `store` port keeps the chat's standing keys under `standing/<chat>/` (words said to standing
  sessions and to a turn's lead between runs live as `rph.said` input submissions in the chat's
  database; any untaken pre-patch lead inbox items under `standing/<chat>/` are read once).

What every host sees, whether or not it gives the ports: every record's agent carries `agentLane`
and `tier` from its definition, and `key` on a standing session's own agent and on a turn's lead
(its definition's name), and a streamed piece carries its agent's `key` (`TraceDelta.key`); the
trace has `stretch_began`, `spoke`, `heard` and `window_changed`, and `run_started` may say `run:
"stretch"` (the owner's words to an idle session), which ends with `run_ended` as a turn's run does;
every turn writes the reply window's record, `windows/reply/record.jsonl` in its folder.

What the harness gives for them:

- `harness.answer` resolves once every stretch the turn caused has ended, through every session those
  woke; `harness.turnLeft` stops them, and what was said under the turn stays, off every line without
  it. The words between turns that the owner gives a session are recorded under the chat's newest
  turn, so a swipe of that turn's reply takes them back.
- `harness.sessions.standing(user, chat)`: each standing session (`StandingView`: its key, session id,
  definition, whom it plays, its state, its stretches, its last stretch on the chat's line at its
  head, the window that stretch left, and the words and payloads waiting). `sessions.stretches(user,
  chat, turn)`: the stretches recorded under a turn (`StretchView`). A stretch that failed, whatever
  caused it (a turn, a job, the owner's words), carries its cause whole in `error` (`StretchView.error`,
  `StandingView.last.error`), as its record keeps it: the words a page shows for why it failed.
  `sessions.list` shows each with `kind: "standing"` and its `key`.
- For a control picker, call `harness.sessions.standingPage(user, chat, { limit, bytes, cursor, signal })`.
  The request and each field are optional. Set a positive row limit for the visible slice
  (default `sessions.page`, using its shipped default if configuration cannot be read)
  and optionally a positive byte budget for the serialized items.
  The page visits up to that many current Pi standing documents in creation order, with
  one lookahead for continuation. It returns `{ items, gaps, next?, unavailable? }`. Follow
  `next` as `cursor` even after an empty page. It binds this harness, user, chat, database
  and initial upper document id. Later creations appear on a fresh read. Retirements are
  skipped and state is live on each page. `gaps` counts unreadable or individually oversized
  rows. An unavailable page or a stale cursor gives no evidence of an empty chat.
  A cold read inspects the existing chat database without starting recovery or carrying old
  files. Earlier records in its standing index participate. Catalog entries without a Pi
  index cannot supply a control until normal opening or carry establishes the record.
- Each `StandingSummary` gives `{ key, session, state, incarnation, rev }`. Use the exact
  key even when two keys share a normalized session id. The incarnation identifies one
  creation of the Pi index in this user and chat. The opaque revision also covers the
  harness lifetime, physical file, index revision, conversation binding, entry and submission
  tips, Pi inbox and live revisions, current standing state and local session pause changes.
  Re-read `harness.sessions.standingSummary(user, chat, key, signal?)` at the press. It returns
  one summary or `undefined` for absent or unavailable evidence. Both reads reject on abort.
  Compare incarnation and revision, check current runs, and verify the caller, path and
  generation again before acting. These reads confer no authority. Paired controls still
  require the host's own authenticated command and hold restoration.
- `JobView.key`: the session a job's agent ran as, where its definition stands; such a job is that
  session's stretch, its report the stretch's last words.
- `RunView.sessions`: the sessions whose stretches count to a run, at work now (`SessionAtWork`: the
  key, its stretch's agent handle in the run, its lane and tier, `working`, `waiting`, `listening` or
  `paused`), and `RunView.what` `"stretch"`.
- `harness.windows.read(scope, name)`: a shared window read whole (`SharedWindowView`: its life, its
  members, its lock, each part with every version whole, its conversation, the windows inside it), as
  the line of the scope's turn stands, at the chat's head where the scope names no turn; undefined
  where there is none. `name` `reply` is the turn's reply draft.
- A window's name may hold `/` (`play/table`, a window inside `play/table` named
  `play/table/knot`), and an agent is given one by name as `window:<name>` or
  `window:<name>/<part>`. Such a name is read first as the part after its last `/` of the window
  before it, and where that hands nothing as the window the whole name names, each as the agent
  given it may read it ([files.md](files.md), Shared windows). Under one window, then, a part hides a
  window inside it of the same name: a host names no two alike.
- On `live`, the owner's presses alone (`OWNER_ONLY`): `tell(user, chat, to, words, {wake?,
  urgent?})`, the owner's words to `@<key>`, `@<definition>:<words>` or a shared window by name,
  answering what became of them (`at-work`, heard at its next request; `inbox`, taken at its next
  stretch; `woken`, a stretch begun; `window`, said into the window; false where `to` names neither);
  `pauseSession` and `letGoSession`, which hold one session before its next request (`paused`, then
  `resumed`); `stopSession`, which stops the stretch at work and what it started, its inbox and work
  kept (false where none is at work).
- The setting `limits.chat.agentsAtOnce` counts the agents at work at once across a chat's turn, its
  jobs and its sessions' stretches ([settings.md](settings.md)).

## Upgrading a host to the Stock contracts

The new members in `rp-harness/contract` are staged for compatible upgrades. A host running
the earlier implementation can keep using the existing interfaces above. Check the complete
set for an operation before enabling it. Treat missing members and unverifiable old records
as unavailable for that operation. Never retry a refused action through a legacy method.

A matched installation requires these capabilities.

| Interface | What to supply or require |
|---|---|
| `Environment` | `owner`, `work`, `evidence`, `contracts` with its private connection, `approvals`, both `trace.record` and `trace.stream` |
| `Harness` | `activity`, `work`, `evidence`, `artifacts`, `contracts`, `definitions.effectiveWorkflows` |
| Controls | `live.command`, `live.receipt`, `live.waitRecords`, lane presses, player answer, retry, run-on, `approvals.decide`, `talks.closeThread` and `talks.closeReceipt` |
| Sessions and reads | `sessions.incarnation`, `sessions.forgetStanding`, `sessions.notes`, `talks.head`, `talks.heads`, `talks.page`, `talks.entryRange`, `windows.head`, `windows.page`, `watches.runHeads`, `watches.tracePage`, `watches.streamRange` |
| Writes and output | Trusted admission, basis, source and receipt metadata for affected operations, complete cuts for carry and `ReplySink.accepted` for reply delivery |

A picker can omit both `ModelChoice.maxReply` (output tokens) and `maxReplySource` if
the limit is unknown. The source distinguishes a configured override, provider metadata
and the catalog. Outside tools remain opt-in.

### Authentication and controls

Construct `TrustedScope` from the authenticated request or verified durable submission.
Resolve the host, user, principal, current grant, generation and path there.
`TrustedRunScope` adds the session and `TrustedChatScope` requires a chat. For chatless
work give `chat: undefined` and an authorized space. Check every repeated user, chat,
session, turn, run and recipient against that context. Bind callbacks to the originating
store, seat, producer, submission and attempt independently of their payload. Recheck
current access before reading, publishing, delivering or changing anything. A handle, a
method's presence and a field supplied by a tool confer no rights.

For a human press or an express Assistant mandate, issue an `OwnerScope.intent` reference
to an independently authenticated record of that request. Use `live.command(scope,
control, variant)` for retryable commands. The harness sends `owner.authorize` the
candidate at admission and again at effect. Recompute its digest from the canonical scope,
control and entire variant. Check the record, actor, grant, epoch, generation, operation,
observed revision and every argument, including answer text, decision, reason, options
and target. Return false on any mismatch. Reject unbound requests even on a shared
environment. Never infer the caller from the last request or a selected chat.

Compare the observed state atomically with the mutation. Persist the operation, digest,
typed result and receipt. Repeating the same authorized operation returns the recorded
outcome. A changed digest conflicts. Use `live.receipt` to distinguish pending, effective,
refused and uncertain operations, affected targets and survivors.

* Require generation, revision, holds, waits and `asking` on new run views. A missing
  `asking` is unknown. Compare the exact open player question, run, agent, call and
  revision, including for an empty answer. Preserve a terminal unanswered question.
  Use `approvals.decide` with the original `ApprovalTarget`, including its tool, lane,
  generation and argument digest. Never infer approval from a missing port.
* For `answerJob`, require `JobView.asks.target` with a unique question id and revision
  each time a threshold is reached. For `cancelJob`, use `JobView.target`, including
  the observed run or an explicit null for a queued job. For `stopTalk`, use the exact
  session, head revision and `TalkHead.stoppable` run and generation. A later execution
  with the same job or thread id is a different target.
* For `letGoItems` and `handoff`, read `sessions.holding` and require the original
  key, incarnation, window revision and each selected item's revision. Lock aliases
  and check the incarnation again before `sessions.forgetStanding`. Refuse active
  writers and dependencies. Persist the cutoff and recover deletion before listing
  a new incarnation. Preserve all other sessions and the shared seat.
* The positional lane, player, retry and run-on calls return promises. Require a bound
  owner and control on paired calls and resolve the same canonical variant. Legacy
  id-only calls cannot safely target a replacement. A lane release clears only its own
  hold. Stop fences admission and delivery before aborting owned work. Emit
  `tried_again` and `runs_on` only on actual use. Keep a single durable `WaitRecord`
  through progress and resolution. Database carry and held waits have no agent.

### Assignments, sources and effects

A first `work.start` cites the host's verified root request in `origin.root`. A child
cites its admitted parent work. Intersect current rights, membership, lifetime and
budgets at each use, including nested calls. Initial joins select slots. Resolve those
once to pinned piece ids when the start commits, retaining a receipt for every refused
slot. Later joins use ids. Reject inaccessible, duplicate, empty and cyclic selections.
Detaching releases the waiter. A transfer requires acceptance and new limits. A
submission cancellation must match assignment, piece, attempt, submission, generation
and revision. Preserve other submissions to the same peer.

Continue the first piece page with `work.read` at the returned revision. Use
`work.details` for joins, subscriptions, ready and pending outcomes and individual
piece histories. Pin the assignment and applicable join or piece revision. Read results
by exact work attempt and immutable result ref. A partial remains provisional.
Only the admitted executor can publish partials, ask or settle. Steering a child
confers no owner controls.

IDs are opaque and times are UTC milliseconds. A `Ref` identifies immutable content by
space, kind, id, revision, optional part and digest. Compare decimal `Sequence` values
as integers within one source store. Keep trace positions numeric. Validate `Basis`
including visibility and collection versions even for an empty query. Authenticate the
scope and producer generation separately for `work.record` and `evidence.publish`.
Acknowledge only after durable intake. Deduplicate by store, sequence and event id,
rejecting conflicting reuse.

`evidence.coverage` separates offered, admitted, request-visible, transport, response and
acknowledgement for each recipient and request. Record the actual transformed material
against Pi's ContextView with size, unit, form, digest and span. Keep reader and summary
deliveries distinct. Missing evidence stays unknown. `evidence.refresh` replaces stale
sources before the next safe request or holds the continuation. Preserve prior requests.

Register actions and recovery policy on `HostTool.admission`. The harness supplies
`ToolCtx.admission` from its checkpoint, including nested invocations. Persist the
intent before dispatch, binding operation and index to actor, target, canonical argument
digest, basis and consent. Replays join pending work or read its receipt even after
undo. Reconcile uncertain delivery at the destination before retry. Keep source and
receipt metadata out of tool arguments, tool content and public traces. Project a
permitted field list at publication.

### Checking a producer plan

The paired harness calls `producer.authorize(call, admission?, proof?)` first with
an undefined admission, before reserving units or asking a participant to prepare.
It calls again with the admission before dispatch and when reauthorizing a recorded
result. Existing hosts can ignore the optional third argument. A writer that needs
this comparison must refuse when it is missing or differs from the admitted plan.
The proof contains only `identity`, the opaque Pi task digest, and `argsDigest`, the
effective argument digest. Keep both private to the authenticated producer. Never
accept them from tool input or forward them into prompts, results or traces.

Define `K(...parts)` as lowercase hexadecimal SHA-256 of the UTF-8 bytes of the
compact JSON array `parts`. Use JavaScript `JSON.stringify` with each object rebuilt
recursively from `Object.keys(object).sort()` in that order. Keep array order,
the usual JSON integer-key enumeration and explicit nulls. Omit undefined object
properties. Use finite JSON numbers. Hash a single value in a one-element array.

* Check `proof.argsDigest` against `K(call.args)` when `call.gateArgs` is undefined,
  otherwise against `K(call.args, call.gateArgs)`. Include both even when they
  compare equal. These are the actual validated arguments and any separate
  post-hook arguments held by the gate.
* For each planned unit, in order, take `action`, `bindingRev`, `target`, `local`
  and `resolved` from that unit. Use the entire target reference. Omit absent
  `bindingRev` and `local`, preserving explicit `false`. Keep the approval references
  in plan order, including the empty array. The exact `EffectIntent.argsDigest` is
  `K(proof.identity, proof.argsDigest, resolved, { action, bindingRev, target, local }, K(plan.approvals))`.
* Bind the original operation, unit index, invocation and optional parent invocation
  to the authenticated actor, work, basis, kind, destination and optional consent
  reference. Compare the entire intent at prepare and dispatch. Keep one reservation
  for that operation and index. The two digests supply no permission, receipt or
  evidence of a participant decision.

### Bindings and publication

Resolve `ContractWorkflowView.header.contracts` through `definitions.effectiveWorkflows`
while older workflow views carry JSON. Validate versions, roles, conditions and actions
against the host registry. Reject unsafe references, invalid definitions and cycles.
Use `contracts.bindings` by work to discover the current binding revision, then pin
`at` for history. Verified absence differs from an explicit empty policy. A missing
artifact leaves its use pending. `contracts.rebind` checks the prior revision and
reviewed comparison, then atomically replaces all requirements or records proof of an
empty policy. Preserve prior obligations on conflict or unresolved evidence.

Only creation uses a null expected artifact revision. Keep writing, binding, locking
and signing rights separate. Binding grants no access. Read `artifacts.attestations`
by immutable artifact ref for locks, approvals and declines. Preserve signer, role,
definition and decision at the historical revision. Amend against the lock with a reason
and recheck affected dependants.

At construction supply the host participant on `Environment.contracts`. Its `connect`
callback receives the harness participant privately. Restrict both handles to the trusted
commit and recovery path. Revoke the connection on close. Prepare in scope and id order,
pin revisions, grants, bindings and ACLs through the owning commit, and finish by exact
scope, operation and index. After restart ask the other participant for its durable
decision before releasing a pin. A timeout leaves the operation unresolved.

Buffer each part privately, including live, automatic, fallback and delegated releases.
Use `ReplySink.accepted` only with the exact committed decision and immutable part,
including separators. Before forwarding any bytes, verify scope, generation, work, fence,
receipt, order, digest and span against the accepted revision. Deduplicate delivery by
operation, index, part and span. Await placement before the next span or finish. Hold the
remainder on refusal or uncertainty. Never fall back to bare `content` or use a later
release notification to authorize earlier output.

### Closing an Assistant thread

On a paired host, use the owner's authenticated `talks.head` result. The target of
`talks.closeThread(scope, control, target)` is `{ id: head.view.session, generation:
head.generation, rev: head.rev, run: null }`. Give the control a new `op`, the observed
`expectedRev`, the current path's `epoch` and its `attempt` when present. Omit run,
turn and session incarnation. Authenticate `{ kind: "closeTalk", target }` as an
`OwnerCommand` on that session's own writer. Use a command lease with action
`closeTalk`, the original operation and a `talk` reference to that session and revision.
The `command` intent names the operation and revision and carries the canonical digest
of `[trustedRunScope, control, variant]` before adding the intent to the scope.
Hold the same independently authorized catalog as the producer for a chatless thread.

Close keeps the thread listed, closes its session and lets a reply finish. A new
message reopens the thread. To stop a reply, use the separate live Stop command.
After disconnect, recover with `talks.closeReceipt(scope, op)` under the original
press and grant. A missing receipt or an exception gives no proof of completion.
If catalog publication is pending, repeat the exact original Close to finish that
publication. A stale head requires a new observation and a new press. Older heads
without a verified writer require an indexed admission before Close is available.
Only an unpaired host can use `talks.close(scope)`.

### Bounded reads and carry

Use `talks.head` even when no run is active. Only `view.run` identifies a current run.
`first` carries a bounded preview and immutable detail ref. For chatless `heads`, pass
`where.chat` as null with the explicit chatless scope. Discover historical generations
for one run with `watches.runHeads` and the exact window revision with `windows.head`.
Never widen an unavailable target or rebuild a page by reading the whole history.

Bound serialized bytes, returned rows and visited rows or chunks even when the caller
omits limits. Bind cursors to reader, scope, source, generation, query, epoch and cut.
Continue with the same query and `next` as `cursor`, including for `work.read`,
`work.events`, `work.check` and `evidence.refresh`. Advance `through` past filtered
items even on an empty page. The high watermark can lie beyond that position. Reject
stale cursors. Report gaps, unavailable detail and indexing explicitly.

Use `evidence.range` on an authorized immutable detail ref and field for tool arguments,
results, window speech and other oversized fields. Preserve the invocation id and
result ref separately from the provider's call id. A null identity on old history
precludes an inferred link. Resume a range at `next` with its returned cursor and
the same revision. Respect cancellation and missing spans. Offsets are half-open UTF-16
positions. Avoid splitting surrogate pairs.

Use the paired `record` and `stream` sinks once per item. Keep legacy subscriptions for
older callers. Recover gaps with scoped `tracePage` and `streamRange`. Compare run scope,
path epoch and generation before joining pieces, even when a resumed job keeps its run id.
A committed `tracePage` summary can include `parent`, the run, agent and tool call that
started this stint. It remains available with `fields: "none"`. An older index can lack
that link. Keep the helper visible without guessing a call from the agent id.
Track text and thinking offsets independently per agent, numeric call and attempt. Each
present field requires its own offset. A late piece cannot reactivate a prior execution.

For carry require the matching complete `TurnReleasePoint.cut`, including Pi entry
positions, session incarnations, inbox revisions, windows and parts. Reject a missing or
partial cut or conflicting `asOf`. Never substitute a later snapshot. Scope notes by
reader, session, source digest and visible ancestry. Resolve canonical `playedBy` and
`membershipRev` before personal aliases. Recheck membership on delivery and preserve
private history with its original reader. Freeze selected job member ids at admission.
For `FactValue.rowGroups`, match by source row index and emit each selected row once in
source order. Report each `FlippedChange` from `dropStaged` once.

### Shutdown and outside tools

`activity(HostUserScope)` is a synchronous constant-time snapshot across all seats of the
authenticated host and user. Validate the bound principal, grant and generation locally.
Count admitted work until checkpointed, pending writes through durable completion and
unresolved operations. Dormant checkpointed tasks alone do not count. Missing counters,
unverifiable authority, stale ownership, incomplete recovery or a closed observer preclude
an idle result. Hold the host admission barrier through the final check and stop decision.
Require idle with three zeros together with no accepted requests, active turns, jobs,
live runs or unresolved host effects. An absent method, exception, busy or unknown
blocks idle shutdown.

Keep `web_search` on `web`. `web_fetch` needs a host-approved `webFetch` transport and
the exact `http-tool` switch. `bash` needs a `command-tool` switch and a restricted Pi
`Shell` and root supplied by `bash.restricted` for Pi's `createBashTool`. Recheck origin,
isolation, rights, lane, byte and time limits and cancellation at every direct or nested
call. Disable unavailable tools. Never fall back to an unrestricted client or local shell.

## Checking a host: the kit

`rp-harness/testing/kit` checks each port against what the contract asks, area by area (`files`,
`chat`, `lore`, `prompt`, `facts`, `tools`, `store`, `trace`, `models`, `durable`; the last asks nothing of a host that gives no `durable` port, and holds the resumable cases: a lead's work and a turn's ended batches found again after a close). Give it a factory that lays
the kit's seed (`KIT_SEED`: a user, a chat, its files, messages, lore) into a fresh place in your
host's own way and makes the environment over it. A host whose ports are built apart runs one area
against one port with `runKitPart(name, area, make)`.

A host that gives the `durable` port is held to Pi's own conformance suite for a storage
(`registerStorageConformance`) at the places it gives: each of Pi's cases runs on a fresh database
opened as a seat opens its own, once at `file({ user, session })` for a new root session of no chat
(its folder removed after the case) and once in the folder `file({ user, chat })` gives the kit's
chat, on a file of the kit's own, `kit-pi-storage-<n>.sqlite`, beside the chat's database and never
the chat's database itself (that file, its `-wal` and its `-shm` removed after the case, and the folder
too where the case made it; the case fails if any is left, and holds nothing more of your folder).
So a disk, a path or a lock of yours that breaks SQLite where you keep databases is found by the
kit. A host that gives no `durable` port is not asked for it.

Then it plays the harness over the whole host, in six parts, each case on a host made again over a
place of its own holding the play seed (`kitPlaySeed()`: the kit's chat, RPH's shipped files as its
shipped level, the kit's agent definitions at the global level, and `cast`, the characters the chat
keeps). Lay it as you lay `KIT_SEED`. Where your shipped level has its own copy of a file the seed
also lays, yours is laid over the seed's and stands; no case holds the wording of a shipped file.
Each definition answers from a script, so no model is called.

You keep your own ids. The kit never expects a character's id to be the one `cast` gives: it asks
your `names.played` for the character by its name (`Wren Alder`, told the definition) and reads the
id you answer, and expects that character's session at `<definition>:<your id>` and a call naming
either the name or your id to reach it.

- `standing`: a lead's words wake a session's stretch and its last words answer the wait, its
  database where your `durable` port places it; the owner's payload waits without waking, words that
  wake begin a stretch run, urgent words go before it at its next request; a restart finds the
  session, its inbox and its work, and a `delegate` to its definition goes on from it; a swipe takes
  back what the session lived and what was said under the swiped turn, and the turn shown again
  brings them back; a chat made new has no source.
- `say`: `@<definition>:<name>` and `@<definition>:<your id>` reach one session, `played` told the
  definition; words into a window wake its writer and never its reader, who sees them when it opens
  the window; an answer comes back through `listen`; `speaks:` narrows whom an agent speaks to; an
  agent a run starts reaches no session and speaks into a window it is a member of.
- `windows`: a turn's window made, written, locked, refused to a writer, amended with a reason and its
  members changed, read whole; what another agent writes in a window an agent holds open, shown to it
  once and not again; a scene's and the chat's window read after a restart, and the window a session's
  stretch made, wrote in and spoke into found whole after one; the chat's windows kept in your
  `Places.windows`; a scene's window read as the line stands; the reply as the window `reply` under
  the reply tools; `window:<name>` given to a member and not to another.
- `approvals`: a call on a lane set to Confirm asks the host once by id, runs on the user's answer
  and settles; a stop while waiting takes the question down; a job's question outlives a restart.
- `waits`: a turn's pending approval outlives a restart, asked again by the same id and run once on
  the owner's yes; a turn cut mid-call stays parked (`resumable` with `parked: true`, shown in
  `live.waiting`) and is taken up whole on resume; a session's pause is preserved across a restart
  with no model call until let go; and a lead's `say` with `wait: true` cut mid-wait is answered by
  the standing session's piece across a restart.
- `start`: three turns of a lead keep their cached start across calls and turns, with tools in the
  same order every turn.

Every run of the kit, whole or of one part, also plays a turn whose first model call's stream drops:
the call is made again inside the same run, as Pi's retries make it, and the turn's reply is
released. A host whose install leaves out the patches RPH runs Pi with (`patchedDependencies` and
the files in `patches/`, above) fails it.

The kit does not check that a branched chat's sessions begin as its source's stood: that needs a host
that makes a branch, and no host the kit plays makes one. Its `source` case asks only that a chat made
new has none.

`runKitEnv(name, make, { listFiles? })` holds the environment of Pi's your files stand on to Pi's own
conformance cases (`registerEnvConformance`): `make(cwd)` gives one whose commands run, and whose
relative paths resolve, in `cwd`, a fresh empty folder for each case. `listFiles`: your environment
has Pi's optional `listFiles`, which the cases then check too. The folder host runs it with
`machineEnv({ cwd })`. Pi gives no environment in memory, so it runs on the disk.

Tell it what you give of the optional ports (`KitGives`): `standing` (your `durable` port), `line`
(`chat.line`, with your factory's `plays`), `source`, `played` and `windows` (`Places.windows`). A
case that needs what you do not declare is skipped, its name ending `(skipped: not asked: …)` with what it
wants, and counted among the skips. A host that gives one of them without declaring it, or declares
one it does not give, fails the case "the host gives the optional ports its run of the kit
declares"; giving `durable` is giving standing sessions, since the harness runs them on any host that
gives it, so a host with `durable` declares `standing`. A host that keeps the line of turns gives
`plays` beside its environment: `turn(scope, prompt, parent?)`, the turn the kit is about to play,
made after `parent`, with the prompt your chat application would have sent; `left(scope)`, a turn
swiped away. The kit tells the harness itself.

```ts
import { runContractKit, type KitFactory } from "rp-harness/testing/kit";

const make: KitFactory = async (seed, place) => {
  const env = await myHost(seed, place);       // lay the seed, build the environment
  return {
    env,
    close: () => env.close(),
    plays: { turn: (scope, prompt, parent) => env.turnAsked(scope, prompt, parent), left: (scope) => env.turnLeft(scope) },
  };
};
runContractKit("my host", make, { standing: true, line: true, played: true }); // under `bun test`
```

A host whose ports are built apart runs a part alone with `runKitPlay(name, part, make, gives)`, its
factory making the whole environment. `test/hosts/folder-kit.ts` is the folder host's factory; it
gives `plays` and declares every optional port. `rp-harness/testing/rig` gives a scripted model and
a clock for a host's own tests of whole turns.
