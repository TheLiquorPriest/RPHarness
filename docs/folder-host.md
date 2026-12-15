# The folder host

A host for RPH over one directory: point it at a folder and play a chat from the command line,
with no chat application. It is also what RPH's own tests run on.

## The directory

```
<dir>/files/                          the agents' tree: the global level
<dir>/files/config.yml                the global config and settings (docs/settings.md)
<dir>/files/.agents/ .profiles/ .skills/ .workflows/ .rules/ .hooks/ .prompts/ .tools/   your files of each kind (docs/files.md)
<dir>/files/defaults/                 the shipped level: RPH's own files, laid there by the first command
<dir>/files/chats/<character>/        a character level (agents/, rules/, skills/, workflows/)
<dir>/files/chats/<character>/<chat>/ a chat level, the agents' root (agents/, rules/, skills/, workflows/, hooks/, config.yml,
                                      persistent-workspace/, sessions/, windows/, PROMPT-MAP.md, LORE-INDEX.md)
<dir>/host/chats/<chat>/chat.json     the chat: { "character": "<folder>", "preset": null, "user": "<name>", "lore": ["<source>"],
                                      "characters": [{ "id", "name" }] }
<dir>/host/chats/<chat>/turns.jsonl   each turn given a prompt, after the turn it follows, and each that left the path
<dir>/host/chats/<chat>/system.md     what a turn's prompt opens with (the preset, the card); optional
<dir>/host/chats/<chat>/messages.jsonl  the chat's path, one message a line: { "id", "role", "name", "text", "hidden"?, "turn"? }
<dir>/host/lore/*.json                lore entries, one a file: { "id", "source", "title", "keys", "text", "gist"? }
<dir>/host/facts.json                 the facts the host declares and their values by chat: { "defs": [], "values": {} }
<dir>/host/tools.json                 the tools manifest, unless --manifest names another
<dir>/host/config.json                the host's own limits and its web search's address
<dir>/host/permissions.json           each lane's auto, confirm or never, by chat or "*": { "*": { "world": "confirm" } }
<dir>/host/switches.json              what is switched on: written by `allow` and `deny` alone
<dir>/host/moved.json                 shipped file and definition moves the host has recorded (`FilesPort.moved`)
<dir>/host/carried.json               per-agent and profile keys carried out of `config.yml` (`FilesPort.carried`)
<dir>/host/stores/<store>/            other stores archive_search reads (*.md, *.txt; ABOUT.md says what it is)
<dir>/host/records/<name>/            what gap_check searches besides chat and lore, by folder
<dir>/host/user/<hash>/               each user's connections, secrets, store and job records
<dir>/host/log.jsonl                  the log
```

`host/chats/<chat>/` also keeps each turn's given prompt (`turns/<turn>/`), what RPH told the host
(`events.jsonl`) and its trace (`trace.jsonl`, each run's streamed text in `deltas/`).

Each chat keeps one database in its folder, beside its sessions, `rph.sqlite` (a job or a talk of no
chat keeps one of its own under the user's jobs folder), and the harness runs its agents on pi durable
there: a run is stored as it goes and goes on after the host starts again, and every session's lines
are kept in it. An earlier build kept a database for each root session in that session's folder,
`sessions/<session>/rph.sqlite`: the host finds each there (`earlierSessions`), and the harness
carries it into the chat's database at the chat's first open and never writes it. A session an earlier
build kept in `sessions/<session>/<session>.jsonl` is read from that file, which is never written
again. Made with `durable: false`, the host runs every agent in memory and keeps each session in its
`.jsonl` file, as before, and has no standing sessions.

When a forget takes sessions of a chat, the host takes out of `events.jsonl` and `trace.jsonl` their
lines and their jobs', the streamed text of their runs and their own records, and of `turns/<turn>/`
the records of the turns they played (the given prompt and where it was found, and their agents'
lines of the turn's writes), keeping what a session that stays wrote there; then it removes from the
chat's folder exactly the folders and files the forget named.

A standing session is a root session too, `st-<key>`, kept in its chat's database ([files.md](files.md),
Standing sessions). Its key for a character is found among the chat's `characters` in `chat.json`,
by id or by name (`names.played`); words that name nobody there are taken as both. The chat's line of
turns (`chat.line`) is what the host was told: `givePrompt(scope, prompt, parent)` puts the turn
after `parent` (null: after none; left out: after the newest turn on the line), and `turnLeft(scope)`
marks it off the path, both written to `turns.jsonl`. The folder host makes no branches, so a chat
has no source. The chat's own shared windows are kept in its `windows/` folder (`Places.windows`).

The tools manifest is `{ "tools": [ { "name", "family", "tier": "read"|"write"|"external", "lane"?, "description" or "descriptionFile", "parameters" (an object schema), "command"? } ] }`.
A tool with a `command` runs it as you with its arguments as JSON on stdin, once switched on; its JSON
answer is the result. From the command line only such tools run (a program that embeds the folder
host gives the others their handlers).

The limits you omit from `host/config.json` keep the values shown here.

`{ "files": { "findHits": 200, "grepBytes": 1048576, "grepLineChars": 1000, "listDepth": 1, "flushFolders": true, "watchMaxFolders": 10000, "watchPollMs": 2000 }, "search": { "hits": 20, "snippetChars": 80 }, "tools": { "commandTimeoutSeconds": 30, "maxAnswerBytes": 1048576 }, "web": { "address": "https://…" } }`

The host reads four `files` keys once when it creates the disk (`flushFolders`, `watchMaxFolders`,
`watchMode` and `watchPollMs`). A file search reads the current values of `files.findHits`,
`files.grepBytes`, `files.grepLineChars` and `files.listDepth`. The host also rereads the `search`
and `tools` limits when it uses them.

- `flushFolders`: whether a folder is flushed after a file is written whole in it, so that the new
  file is still there after a power loss (on by default; off writes faster, and a power loss may then
  give back the old file).
- `watchMaxFolders`: the most folders a watch on the agents' files may stand over; a watch over more
  is not set, or stops where its folders grow past it, and its files are read again before each
  request, as without a watch.
- Set `watchMode` to `"native"` or `"polling"` to choose how Pi watches files. If omitted, the host
  uses polling on macOS because opening and closing native watches can stall a turn or shutdown.
  Elsewhere Pi chooses the mode. A host that supplies its own `env` controls its own watches.
- `watchPollMs` sets the interval between snapshots in milliseconds. To keep a polling watch, set
  `files.watchPolling` to `true` in the global `config.yml` and leave `files.watch` on. Otherwise RPH
  stops the polling watch and reads the files again before each request.

Every file the host reads or writes goes through Pi's environment (`createFolderHost({ env })`, this
machine's `machineEnv` when it is left out) and `hostDisk` ([hosts.md](hosts.md), A host's files on
Pi's environment): what it is asked to change in a file is done in the order it was asked, a file is
written whole with mode 0644 (a secret 0600, its folder 0700, whatever mode that folder had), and a
read is of the file the view's look found, never of a link swapped in since. Its file port gives a
watch (`FilesPort.watch`), Pi's watch over the view's paths. The web searcher is asked `GET <address>?q=<words>&limit=<n>` and
answers a JSON list of `{ "url", "title", "snippet" }`.

## The command line

```
bun src/hosts/folder/cli.ts <dir> [--manifest <file>] [--chat <id>] [--user <name>] [--lead <definition>] [--carry continuing|records|nothing] <command>
```

(`rph-folder` runs the same command.) The chat is `--chat`, or the one chat under
`host/chats/`; the user `--user`, or the one `chat.json` names, or the one the host keeps records for;
the lead `--lead`, or the `turn.lead` setting.

| Command | What it does |
|---|---|
| `say "<message>"` | Adds your message to the chat, plays a turn: the reply streams to stdout, progress lines to stderr, and is kept as the chat's next message. A turn that keeps no reply is dropped from the path and the command exits 1. |
| `swipe` | The last reply leaves the path (its notes are put back) and the turn is played again. |
| `jobs [list]` | Your jobs. `jobs start <agent> "<brief>"`, `jobs hold\|letgo\|again\|resume\|cancel <id>`, `jobs carry <id> [--calls N] [--tokens N] [--tokens-in N] [--tokens-out N] [--time S]`, `jobs answer <id> on\|end`. |
| `sessions [list]` | The chat's sessions. `sessions close`, `sessions reopen`, `sessions compact` (at the next turn) act on the scene's session. |
| `waiting` | Everything that runs a command or calls out, and where it stands: your files' hooks, rule commands, command and HTTP tools and MCP servers, the manifest's command tools, connections whose key waits. |
| `allow <name>`, `deny <name>` | The only way one of them is switched on (for exactly what it runs now) or off. |
| `answer` | The questions a lane set to Confirm waits on. `answer <call> yes\|no [reason]` answers one; the turn that asked goes on. |
| `connections` | Your connections, each with its newest tag check. |
| `connect <name> --provider <p> [--model m] [--base-url u] [--api a] [--auth key\|none] [--default]` | Adds a connection, or changes the one of that name, the key read from stdin: `printf %s "$KEY" \| … connect main --provider deepseek --model deepseek-chat`. Providers: `anthropic`, `openai`, `google`, `openrouter`, `deepseek`, `xai`, `groq`, `mistral`, `openai-compatible`, `anthropic-compatible` (the last two need `--base-url`). |
| `tagcheck <connection>` | Whether a connection keeps the reply's tags: plays the turns of your `.prompts/tag-check.md` on it and sets its `connections.<connection>.reply.form` in `files/config.yml`. |
| `secret <name>` | A secret your HTTP tools and MCP servers send, its value from stdin; nothing takes it away. |

Every command first lists your jobs, so a job a cut-off process left running is kept as interrupted
and said; and before it ends it waits for the jobs it left running (an interrupt leaves them to be
resumed with `jobs resume`).

A write to a lane set to `confirm` waits: the command prints the call and how to answer it from a
second terminal (`answer <call> yes`). Every other call of the same model message waits with it.
