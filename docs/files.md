# The files you write

How a turn is run lives in markdown and YAML files you own. RPH reads them through the host's file
port; code holds no text of its own. This page gives every kind of file and its format. RPH's own
shipped files (`guidance/` in this repository) are the lowest level, and each is an example of its kind.

## Levels and folders

Files are read at four levels, farthest first: **shipped** (RPH's own), **global** (yours, for every
chat), **character** (one character's chats), **chat** (one chat). A file of the same name at a nearer
level replaces the farther one, of every kind. A file that does not parse is reported with its path
and line (on the host's Files page, and by the folder host in its log), is not used, and the farther
file of its name is not used in its place either.

Each level keeps each kind in a folder the host names. In the folder host (and in RPE):

| Kind | Shipped and global | Character | Chat |
|---|---|---|---|
| Agent definitions | `.agents/<name>/` (or `<name>.md`), `_all/`, `_tier.<tier>/`, `_lane.<lane>/` | `agents/` | `agents/` |
| Profiles | `.profiles/<slug>/` (global) | | |
| Skills | `.skills/<name>/SKILL.md` | `skills/` | `skills/` |
| Workflows | `.workflows/<name>.md` | `workflows/` | `workflows/` |
| Rules | `.rules/<name>.md` | `rules/` | `rules/` |
| Hooks | `.hooks/hooks.yml` | | `hooks/hooks.yml` |
| Prompt parts | `.prompts/<name>.md` | | |
| Tool descriptions, your tools | `.tools/<name>.md`, `.tools/<name>.json`, `.tools/mcp.json` | `tools/` (`.md`) | `tools/` (`.md`) |
| Instruction files | `<NAME>.md` at the level's root | the same | the same |
| Config | `config.yml` (global) | | `config.yml` |

Agents see the chat's folder as their root, and the other levels mounted read-only as `@shipped/`,
`@global/` and `@character/`. They write only in the chat's notes folder (`persistent-workspace/`) and
in the turn's own folders (`queries/`, `scratch/`, `output/`, `cache/` under the session's turn folder);
an agent of a run of no turn (a job's) writes in its session's `scratch/` too, where the host gives it.

## Config (`config.yml`)

YAML. Besides the settings ([settings.md](settings.md)), five keys under `stack`, each read at every
level (`stack.off: [WORLD]` is `stack:\n  off: [WORLD]`):

- `stack.off` names switched off, at every level: `stack: { off: [rules/perceptions-owed, TURN, hooks/log-writes, tools/mcp] }`.
  An instruction file by its name; anything else as `<kind>/<name>`.
- `stack.layered` instruction files read at every level that has one, farther first, instead of the nearest
  alone: `stack: { layered: [AGENTS] }`.
- `stack.added` the instruction files a kind of turn adds to the briefing: `stack: { added: { swipe: [SWIPE], delete: [DELETE] } }`.
- `stack.instructions` files added to the stack of every agent that reads instruction files
  (`stack: { instructions: [STYLE, house/canon.md] }`), or per agent (`stack: { instructions: { gm: [house/rules.md] } }`).
  An entry is an instruction file's name, or a path or glob in the agents' view.
- `stack.pins` files handed whole to an agent at the start of each of its runs:
  `stack: { pins: [{ file: persistent-workspace/plan.md, agent: keeper }] }`.

`turn.lead` (a setting) names the definition that leads the chat's turns.

### The provider's cache

`calls.cacheRetention` says how long a provider is asked to keep a prompt: `none`, `short`, `long`, or
`auto`, which is shipped. Under `auto` a chat is in play when a turn begins within the cache's long
lifetime of the session's turn before it: what turns share is then asked the long lifetime and what
changes each turn the short one; a chat not in play asks the short one of everything. A connection's
own setting (`connections.<connection>.cacheRetention`) stands over it, and an agent's
(`agents.<definition>.cacheRetention`) over both. On Anthropic's API the lead's request takes one mark
more than pi-ai places (`calls.cacheFront`): at the end of what its prompt shares with the prompt the
session's previous turn sent, so that the next turn reads that front and writes only what was added to
it. The API takes four marks; where the front's would be a fifth, the tools' mark gives way, which
the system prompt's stands for. On an API that takes one lifetime for the whole request, `auto` asks
the long one while the chat is in play.

With `calls.cacheWarm` on, an agent's request is read once more, asked for one token, when its call
has run, or it has waited on others, to within a margin of the lifetime of the first of what it asked
to keep (`calls.cacheWarmMarginSeconds`; without it pi-ai's own rule, nine tenths of the lifetime).
One read for each request: the agent's next request lets go of it, and an agent whose work has ended
is read no more. The trace records the read as work of its own, under the handle `<agent>-warm` with
the operation `warm`, and its tokens count against the run's limits. A model that thinks to a budget
cannot be read this way; the trace says so once a session (`warm_unmade`).

## Agent definitions (`<agents>/<name>/` and `<agents>/<name>.md`) and profiles (`.profiles/<slug>/`)

An agent definition is a folder `<agents>/<name>/` of small files, each for one part of what the agent
is and runs on, merged key by key across the shared folders (`_all/`, `_tier.<tier>/`, `_lane.<lane>/`)
and the four levels (shipped, global, character, chat), nearest winning and `~` taking back what a
farther folder set. The single-file markdown form (`<agents>/<name>.md`, a YAML header between `---`
lines and the prompt body) is still read at every level: where a folder and `<name>.md` stand at the
same level, the folder is read and the `.md` file is reported on the Files page; a `<name>.md` at a
nearer level stands over a farther folder's `PROMPT.md` and the keys a markdown header can write, while
inheriting the folder keys a markdown header does not hold (`permissions.yml`, `sizes.*`, scenario
overrides). RPH ships no definitions: the lead and every agent are the host's or yours.

### Folder files (`<agents>/<name>/`)

- **`agent.yml`** (identity, read on the definition's own folder, not on `_all/`, `_tier.*` or `_lane.*`):
  `description`, `tier`, `lane`, `standing` (`true` or `false`), `hearsAtWork` (`true` or `false`:
  whether waited-on words steer into this session at its next request while it is at work), and `writer`
  (the definition `write_reply` hands prose to).
- **`PROMPT.md`**: plain markdown (a template: `{{agent}}`, `{{definition}}`, `{{plays}}`), the
  definition's instructions. Only a nearer `PROMPT.md` (or `<name>.md`) replaces it.
- **`config.yml`**: `connection` (or `model` in a `.md` header, `default` for your default connection),
  `model` (model id on that connection), `effort` (`off` to `max`), `tools_as` (`auto`, `native`, `text`),
  `cacheRetention` (`none`, `short`, `long`, `auto`), `deferred` (`on`, `off`), `jobs.atOnce`,
  `limits.*` (`calls`, `tokensIn`, `tokensOut`, `seconds`, `callTokensIn`, `callTokensOut`,
  `callSeconds`, `toolRounds`, `toolsPerAnswer`, `toolsAtOnce`, `messages`), and `sampling.*`
  (`temperature`, `topP`, `topK`, `frequencyPenalty`, `presencePenalty`, `repetitionPenalty`). On
  `_all/config.yml`, `session.<key>.profile` sets a standing session's profile.
- **`tools.yml`**: `tools`, a mapping of tool names, `<family>.*` or `"*"` to `hold` (in its fixed list
  from its first call), `reach` (found and called through `tool_search` and `tool_use`), or `out` (out
  of reach). Within one file, an exact tool name stands over `<family>.*`, which stands over `"*"`.
- **`skills.yml`**: `skills`, a mapping of skill names or `"*"` to `off`, `listed`, `brief`, `always`
  or `when` ([Skills](#skills-skillsnameskillmd)).
- **`permissions.yml`**: what the agent has the right to do; a tool whose right is `no` is neither
  declared to its model, found by `tool_search`, nor run:
  - `speak`: `no`, `all`, or a mapping of `@<key>`, `@<definition>:*` and window patterns to `yes` or
    `no` (longest pattern match wins, `no` breaking ties).
  - `start`: `no`, `all`, or a mapping of definition names or `"*"` to `yes` or `no` (governs
    `delegate`, `task` and `job_start`).
  - `draw`: `yes` or `no` (`picture_draw` and `codemode` drawing).
  - `windows.<name>` (including `"*"` and `<prefix>/*`): `no`, `read`, `write` or `own` (shared windows,
    `reply` among them).
  - `reply.mend` (`write_reply`, `reply_edit`) and `reply.release` (`reply_release`): `yes` or `no`.
  - `sessions.read`, `sessions.pause`, `sessions.stop`, `sessions.tidy` (`session` tool): `no`, `own`
    (sessions of definitions in its `lane`, or itself when `lane` is `none`), or `all`.
  - Host rights such as `records.<lane>`: `yes` or `no` (`HostTool.right`, [hosts.md](hosts.md)).
- **`context.yml`**:
  - `reads`: mapping of instruction file names and `rules` to `on` or `off`.
  - `opening` and `given`: mappings of attachment names to `whole`, `at-hand`, `first`,
    `first-at-hand` or `off`.
  - `sizes`: `thinkingCrosses` (`true` or `false`), `tellTokens`, `tellAtSceneEnd` (`true` or `false`),
    `compactAtCloseTokens`, `compactAtWorkTokens` ([settings.md](settings.md)).

**Scenarios and purposes (`as.<scenario>.*`, `for.<purpose>.*`).** `config.yml`, `tools.yml`,
`skills.yml` and `context.yml` may carry `as.<scenario>` (`lead`, `stretch`, `helper`, `fork`, `writer`,
`reader`, `job`, `job-helper`, `talk`, `owed`) and `for.<purpose>` (any purpose a start's `for` names,
such as `mend-turn` or `take-in`): when an agent runs in that scenario or for that purpose, those keys
stand over the file's top-level keys (purpose over scenario over general; `as.job.profile` in
`config.yml` sets the profile the agent runs on as a job's first agent).

**Profiles (`.profiles/<slug>/`).** Each profile is a folder under `.profiles/` at the global level:
`profile.yml` holds `name` (else the folder's slug), and each row is a folder — `<definition>/`,
`_lane.<lane>/`, `_tier.<tier>/` or `_all/` (`*`) — holding a `config.yml` with any of `connection`,
`model` and `effort` ([settings.md](settings.md), `profile` and `profiles`).

### Single-file markdown form (`<agents>/<name>.md`)

```markdown
---
name: lead
description: The lead of a roleplay; gives the one reply the player sees.
model: default
effort: max
tools: [file_read, file_write, chat_read, lore_search, skill_load, tool_search, tool_use, delegate, reply_release]
reads: [rules]
given:
  - prompt:*
  - session:carry
  - briefing
---
You are the lead of this roleplay ...
```

| Field | What it says |
|---|---|
| `name`, `description` | Its name (the file's) and what it is for. |
| `model` | The connection it runs on, by name or id; `default` (or left out) is the user's default connection. |
| `effort` | How hard its model reasons: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; a level its model does not have is the nearest it has, so `max` is its highest; left out, the connection's own. The setting `connections.<connection>.effort` stands over it for every agent on that connection, and `agents.<definition>.effort` over both ([settings](settings.md)). |
| `tools_as` | How its tools are offered: `auto` (natively until the connection refuses them, then as text), `native`, `text`. |
| `tools` | The tools it holds from its first call. Any other tool it reaches through `tool_search` and `tool_use`; a call of one by its name is answered that it is not in the agent's own list, and that `tool_use` calls it by that name. |
| `out_of_reach` | Families of tools it does not reach by searching. |
| `reads` | The instruction files of its stack, and `rules` for the always-on rules it is named in. Their order in the stack is fixed: `ALL-AGENTS`, the rules, `AGENTS`, `WORLD`, `SIMULATION`, `WRITING`, then other files, the definition, then `TURN`, `PRESET`. |
| `given` | What it is handed at the start of a run, by name (below): all of it where the start names no purpose. A standing session's agent is handed it at each stretch; an item written `first:<name>` is handed on the session's first stretch alone ([Standing sessions](#standing-sessions)). |
| `purposes` | What it is handed for each purpose a start may name, by the same names: `purposes: { take-in: [a, b], check: [c] }`, or one `take-in: [a, b]` line each under it. |
| `opening` | What it is handed once, when its session opens, by the same names. A standing session's opening is made again at every stretch, from what the names find then; what it should be handed once goes in `given:` written `first:`. |
| `standing` | `true`: each agent of this definition is a session of the chat that lives across turns, one for each character it plays ([Standing sessions](#standing-sessions)). Left out, every start of it is an agent of its own, as before. |
| `speaks` | Whom its agents may speak to with `say`, as patterns in quotes: `speaks: ["@character:*", "@gm", gm/table]`. Left out, every session and every shared window they are members of ([Saying and listening](#saying-and-listening)). |
| `starts` | The profiles its agent may start, by their definitions' names (`starts: [character]`): a start of another, by `delegate`, a piece of `task` or `job_start`, is answered with why. Left out, it may start any. |
| `limits` | Its own limits: `calls`, `tokensIn`, `tokensOut`, `time` (s), `callTokensIn`, `callTokensOut`, `callTime` (s), `toolRounds`, `toolsPerAnswer`, `toolsAtOnce`, `messages`. Each setting `agents.<definition>.limits.<limit>` stands over the header's, `~` lifting it; the settings for `time` and `callTime` are `seconds` and `callSeconds` ([settings](settings.md)). |
| `skills` | How each skill stands before its agents, by the skill's name, `"*"` (in quotes: YAML reads a bare `*` as something else) for every skill it does not name: `skills: { "*": listed, combat: always, sandbox: off, verse: when }` ([Skills](#skills-skillsnameskillmd)). Left out, every skill is listed. |
| `writer` | The definition `write_reply` hands the prose to. The writer is an agent like the others: it holds the tools its own `tools:` lists, `skill_load` among them, and its opening lists its skills as `skills:` says, so it may load a skill and read before it writes. Its reply, or the part of it a call asks for, is the text of its message that calls no tool. Live, the reply streams as it is written; a message that begins a tool call is working text from there, and what it held back of that message (`reply.heldSentences`) is dropped, so a line it writes before a call does not reach the chat. One writer serves a turn ([The reply draft](#the-reply-draft)). A writer whose definition says `standing: true` serves the chat, where the host keeps standing sessions: it is the session keyed by its name, each `write_reply` is words said to it with `wait` (the brief laid out by `.prompts/reply-part.md`, what the call attaches given with them), and its stretch is laid the turn's prompt as sent before its work, with the preset's sampling, the reply's longest answer and the prefilled start, at each request and kept in neither its conversation nor its record, so the session goes on from what it wrote in earlier turns and keeps no turn's prompt ([Standing sessions](#standing-sessions)). |
| `tier`, `lane` | Its place in the company and its line of work, each one name (`tier: head`, `lane: record`; `none` for one outside them). A profile's `tier:<tier>` and `lane:<lane>` rows select it by them ([settings](settings.md)); code refuses nothing by either. |

The body is a template ([Templates](#templates)); a sub-agent's may name `{{agent}}`, `{{definition}}`
and `{{plays}}`. A body that names `{{plays}}` or `{{agent}}` gives each instance an opening of its
own, which no two of them share in a provider's cache; the brief's frame says whom an agent plays, so
a body need not.

Names `given:`, `purposes:` and `opening:` take: `prompt:<name>` (`prompt:*` the whole prompt;
`prompt:history[-30:]`; `prompt:lore[e-112]`; `prompt:message[3]`; a slice by its marker),
`session:carry` (what the session carries from earlier turns), `briefing`, `file:<path>`,
`chat:history[scene]`, `chat:history[-30:]`, `chat:history[#120..#179]`, `lore:<id>`, `reply:<part>` and
`reply:*` (a part of the turn's reply draft, and the whole draft, as they stand), and `window:<name>` and
`window:<name>/<part>` (a shared window, or one part of it, as the agent handed it may read it:
[Shared windows](#shared-windows)). Any name written `first:<name>` is that name, handed only where
the agent is no standing session's or it is the session's first stretch. Any name written
`at-hand:<name>` is that name given at hand: found as any other, never laid whole. It stands in the
agent's window as one line (`.prompts/window.md`, `at_hand`: its name, its size, its title where it has
one, and the `window` call that brings it whole), and is never a prompt section. When the agent calls
`bring_back`, that line at the run's start stays untouched (preserving the cached prefix through the work
so far), `window` answers with `back_after`, and the item is laid whole after the work in
`.prompts/window-kept.md`'s layout as an `rph.input` entry; letting it go again edits that entry with
`line` or `note_line` (`rph.window`). `at-hand:prompt:kind(style)` gives each slice of that kind as
a thing of its own, `prompt:<marker>`, with the line the prompt's map keeps for it as its title. The
two marks may stand together, `first:at-hand:<name>`. An agent whose definition does not hold
`window` is handed an at-hand item whole, since it could not bring it. Any other name is a view the
host offers. `prompt:kind(lore)`, handed to an agent of a turn, holds the entries
the lead keeps whole in its window and, for each it let go, its line (`.prompts/prompt-map.md`,
`entry_line`: its size, the `lore_read` call that reads it whole, and the lead's note where it wrote
one, on the entry or on the part of the prompt it let go that holds it). An entry the lead's window
found no place for in the prompt (the host gave no text the prompt carries, and its text as read is
not in it as it stands) is as the slice that holds the most of its lines is: its line where the lead
let that slice go; else whole while the lead holds any of the prompt, and its line once it holds none
of it. `prompt:lore[<id>]` is the entry whole whatever the lead did. The `prompt` tool reads names
the same way, and its map gives each part its size in tokens and says of each activated entry whether
the lead keeps it whole or let it go.

A start names its purpose with `for` (`delegate`, a piece of `task`, `job_start`, and `agent_message`
for the agent it goes on with) and is handed its definition's list for that purpose in place of
`given:`, less the names its `leave` lists, with what its `attach` adds. A start that names no purpose
is handed `given:`, and so is one that names a purpose the definition does not have, whose answer says
so. With `preview: true` nobody is started: the answer lists what the start would hand over, each name
with its size in tokens and who named it (its definition, the caller, or a pin). The Files page shows
each definition's purposes. The `attach` of a `delegate` start or a piece of `task` also takes a name
of the caller's own window ([below](#the-window)), handed over whole even where the caller let it go.

### Tasks

`task` starts every piece of one call at once and answers once all have ended. Each piece is an
instance of a profile, the caller's own unless the call or the piece names another, and reads as its
caller reads: a piece started by an agent that plays a character plays that character. `shared` is
told to every piece before its brief (`.prompts/delegate-brief.md` lays both out); with `together:
true` the pieces share one notes file, named in each brief: `scratch/task-<call>-notes.md` of the
turn's folder, or for a run with no turn (a job's) of its session's folder, where the host lets its
agents write there; where it does not, the pieces work each alone and the answer says so
(`notes_none`). A piece with `fork: true` starts from the caller's own request as it stands: its
first request is the caller's last, byte for byte, then the answer that made the call, each call of
it answered (`fork_here`, `fork_elsewhere`), and its brief; the provider's cache knows it by its
caller's session, and it keeps a session and a file of its own.
The answer is a receipt for each piece: what it used, the lines of `cache/task/<call>.md` that hold
its whole answer, and its answer cut to `tools.taskReceiptTokens` (the lines of `.prompts/delegation.md`).
An agent's answer to `delegate` or `agent_message` longer than `tools.answerReceiptTokens` comes back
the same way: a receipt (`.prompts/delegation.md`'s `receipt` line) with the start of the answer, and
the whole in `cache/answers/<call>.md` of the turn's folder (the session's, for a run with no turn).
Where the caller cannot read that file, or the setting is `~`, the answer comes whole.
While an agent waits for the agents it started, by `task`, `delegate`, a reader or `agent_message`, its place
among the agents at once (`limits.turn.agentsAtOnce` and `limits.chat.agentsAtOnce`) is another's; it takes one again, in line, as the
wait ends. On a session's seat, each awaited helper runs as a Pi Durable child conversation owned by the calling tool task, and the caller sleeps durably on `SubmissionSettled` signals while keeping each piece's outcome on its conversation, so a run that goes on after a restart answers without re-running pieces that had already ended. With `wait: false` on a session's seat, `delegate` and `task` start each helper on its own Pi Durable conversation and return its handle at once without holding the caller: when the helper ends, its answer (or why it failed) arrives as passive `rph.said` words (`helper_done`, `helper_failed`), and `listen { until }` can wait on helper handles as well as standing sessions. A lead with no seat keeps
its thinking in `cache/thinking.jsonl` of the turn's folder, which a resume puts
back. Each sub-agent the lead starts by `delegate` is named in `cache/delegated.jsonl` (the call, its
handle and its session): a run that goes on with a turn a break cut off while one worked makes it
again under its handle, from its own work as its session's file kept it, and the lead's call is
answered as it ends, with nothing cut off.

Work over a list (entries to index, a stretch of history to read, a backlog) is one `task` call: each
piece is one batch, its brief naming that batch alone, with the brief every batch shares in `shared`
and a short running note in the notes file `together: true` gives them. Each piece starts from its
brief and what it is handed, so what one batch read does not ride on the next piece's request, and a
job's agent splits its list the same way (`task` is one of the tools a job's agent may hold). The
pieces count among the agents of the run and its limits (`jobs.run.*` in a job), not among the jobs.

### What an agent that plays a character hands on

An agent it starts plays the same character and holds only what that character may know. So the
names its own call attaches (`attach`, in `task`, `delegate` or `job_start`) are handed over only
where it holds them or could read them itself: a thing of its own window; a lore entry, read as the
one given it reads; a file, a stretch of the chat or a slice of the prompt only where its
definition gives it the tool that reads such a thing (`file_read`, `chat_read`, `prompt`); and a
view of the host's as the host gives it for that character ([hosts.md](hosts.md), `handedBy`). A
name withheld is told in the call's answer (`withheld` in `.prompts/delegation.md`). What its
definition's `given:` and the user's pins name is not its choice and is given as it is. An agent
that plays nobody hands on whatever it names.

### Readers

`lore_read`, `chat_read` and `file_read` take a `question`. Asked with one, the tool reads what it
would have given, whole, and hands it with the question to a reader: an agent of the definition
`tools.reader` names (shipped `reader`; a host ships the definition, RPH ships none). The reader
starts from the question and the texts, each under its name (an entry's id, `chat:<from>-<to>`, a
file's path), laid out by `.prompts/delegate-brief.md`; it reads as its caller reads (the character
its caller plays, it plays), answers once, and leaves no handle. The caller is given the reader's
answer under the line `read` of `.prompts/delegation.md`, and none of the text: an entry read this
way is not kept in the session's lore cache. A reader's own call with a `question` is answered with
why not (`question_none` in `.prompts/tool-notices.md`); where the setting names no definition, or
none by that name is in force, the call is answered with `no_reader` and reads nothing. A reader
counts among the agents a run starts and those at work at once; a definition's `starts:` and the
limit on how deep do not bear on it, since a tool starts it and whatever it would start itself is
held to both. The trace marks its calls `operation: reader`. A host's own tool does the same through
`ToolCtx.reader(question, sources)` ([hosts.md](hosts.md)).

### Code mode

An agent whose `tools` (in its header, or its folder's `tools.yml`) names `codemode` may write a
script: JavaScript that calls its tools as `await tools.<name>(arguments)` and prints what it wants to
read with `text()`, `image()` and `console`. The script runs in a sandbox of its own, with no file
system, network, process, timer or module of the server's; it reaches nothing but its agent's tools.
Its model reads the script's printed output, and only that: nothing a script's calls answered stands
in the agent's work, the earlier turns its session carries or their summing-up, a fork of it, or what
it hands a piece by name. Each call a script makes goes through the same steps as a call of the
agent's own (the owner's word where its tier asks for it, hooks, rules, limits), is traced as the
script's, and is kept in the turn's folder as its answer.

A script calls the agent's own tools, less those only a model calls: `tool_search`, `tool_use`,
`window`, `workflow`, `ask_author` and `codemode` itself. `tool_use` never reaches `codemode`. A
value a script hands a tool, keeps with `store()`, prints or returns is refused in the script where it
is nested deeper than 790 levels, the most the session's database keeps. A script may ask the
classifier named for rules' questions (`rules.classifier.*`), and may draw on the connection named
for pictures (`pictures.connection`, `pictures.model`), only where its agent has the right to draw.
Each such call counts as its agent's, in the turn's, the day's and the database's records.

Nothing of code mode runs until the owner of the server switches it on: it is one thing to switch on,
listed as `code-mode codemode scripts` once for each file that names it, whatever agent that file is
for ([hosts](hosts.md)). Until then a file that names it says so on the Files page, at the line that
names it, and the agent is not given the tool. `codemode.*` bounds each script ([settings](settings.md));
a script's first line, `// @options: {"timeout_ms": …, "max_output_tokens": …}`, may set less than they
do, never more.

Its words are files: `.tools/codemode.md` describes the tool, `.prompts/codemode.md` is what an agent
that holds it is told of the tools its scripts call (the declarations of those that give data, as many
as `codemode.listedTokens` holds, and a line naming the rest), and `.prompts/codemode-answers.md` (a
lines part) words every line of a script's answer and every message the script's own code reads.

### The door on large answers and attachments, and `into`

Every reading tool (`lore_read`, `chat_read`, `file_read`, `file_find`, `file_grep`, `archive_search`,
`prompt`, and any host tool marked `HostTool.reading`) and every item attached to words said to a
session passes the door (`results.doorTokens`, default `6000`, or `results.door.<tool>`; `~` lays
every answer whole). An answer or attachment within the door is laid whole as before. One past the
door is written whole in the turn's folder (`cache/door/<call>.md`, or `cache/given/` for an attachment)
and laid before the agent as one line and a short structural outline (`results.doorOutlineLines`,
`results.doorOutlineLineChars`, worded by `.prompts/tool-notices.md`'s `door` and `door_attached`):
what it is, its size in tokens, where the whole lies, and how to read a span of lines, ask a `reader`
question of it, bring it whole (`whole: true` on a reading tool call), or send it straight into a
shared window (`into: "<window>/<part>"`, which writes the whole into that window part and lays only a
short receipt in the caller's window). When a call would still overflow its model's context before
compaction runs, large tool results already in the window are rescued to their door lines first where
that suffices (`compaction.overflowTries`).

### Pictures (`picture_draw`)

When `pictures.connection` and `pictures.model` name an image connection and model ([settings.md](settings.md))
and an agent's `permissions.draw` is not `no`, the agent is offered `picture_draw` (family `pictures`,
`.tools/picture_draw.md`): it draws from a prompt (and optional reference image files in the agents'
tree, scaled down past `pictures.fromMaxSide` or `pictures.fromMaxBytes`), writes the file under
`pictures.folder` in the turn's `output/` folder (or the session's folder outside a turn), tells the
host (`TurnEvents.picture`), and hands the image back to the agent where `pictures.seen` (or the call's
`see`) is on and the agent's model accepts images (`tokens.pictureTokens` counting each image in
window estimates). Pictures read with `file_read` (PNG, JPEG, GIF, WebP, BMP, identified by bytes) or
carried in requests are fitted to what the target provider accepts within `calls.pictureFitSeconds`.

### The window

An agent whose definition lists the tool `window` sees and changes what its requests carry after its
opening block and its tools, which always stay. Each thing in it has a name: `prompt:<marker>` a slice
of the prompt, `lore:<id>` an entry that activated where its text stands in the prompt,
`briefing:<block>` each of the host's blocks of the briefing (`briefing:rest` what is left of it),
`given:<name>` an item given by name, `carry` what the session carries, `call:<id>` the result of one
of its calls, and `work:<id>..<id>` a stretch of its own work from one call to the results of another;
`reply:<part>` is the newest of its calls' answers that holds a part of the reply draft whole
([The reply draft](#the-reply-draft)).
`window` with nothing asked lists them, each with its size in tokens, its age in calls and where it
stands. A thing let go is one line in its place (`.prompts/window.md`, `line`; with the agent's note,
`note_line`); a lore entry's line also names the `lore_read` call that reads it whole and the line the
host's index keeps for it (`LoreEntry.gist`). A result's call stays with its line. `bring_back` makes
a thing whole again, or, where something inside it stays let go, brings it back with that still its
line, and the answer says which; `handoff` goes on in a fresh window, the agent's note and the things
it keeps laid out by `.prompts/window-kept.md`. What that layout leaves out of them follows it, whole
and plain (all of it, with the part switched off), so a handoff keeps what it names whatever the
layout; a name the window cannot give whole is not kept, and the answer says so. What one call asks
is put in place at the agent's next request, all of it in one step. Each change is checked and
measured on the request as the changes before it leave it, and the answer says what it holds of each
thing, what each later call is spared (the size the trace's `window` record gives) and what the
change costs once (`limits.cachedWeight`, `limits.cacheWriteWeight`). A trace `window` record tells
each change. What a request carries is the agent's conversation in the session's database as it
stands: before each request goes out, what the window changed is written as stored context edits of
the entries it changed (`rph.window`), and a handoff is Pi's own reset head (`pi.reset`) carrying
the fresh window, so nothing before it needs to be edited. Each agent's opening block and its parts live
as Pi `SystemEntry` prompt sections (`pi.system`, with section key meanings kept in `rph.section-keys`):
for a lead continuing a session, when files or tool declarations change within `sessions.openingChangedShare`
(default `0.25`, `0` remaking on every change, `~` remaking only on Apply now), the cached opening stays
untouched and Pi section updates lay `file_changed`, `file_off`, `skills_changed` or `workflows_changed`
after the briefing; past the share (or on Apply now), the opening is made afresh and `guidance_changed`
is told in the briefing. Beside those edits, `rph.window` keeps
the window's state in `data.kept` (what is let go, and what stands in a message of the window's own
making, with the point of the work it was kept at), each thing's text written once by its SHA-256
hash in `data.texts`, and the count of leading fixed-context messages in `data.fixed`. Inputs given
to a conversation are written as `rph.input` (`data.as` naming `steer`, `follow-up` or `message`,
`data.fixed` for a fresh run's fixed context, and `data.laid` for messages the gate laid after the
work); a talk's refused messages are left out of context by `rph.passed` (`data.size`, `data.room`).
An earlier build's conversation is carried once under a `pi.reset` head and `rph.carried-work`
without changing any entry it wrote; `rph.view`, `rph.start`, `rph.queued`, `rph.stretch-window`
and `rph.window-text` are still read from earlier builds and written no more on durable seats. So a
job that goes on after a restart, and a turn's run that goes on with one that ended unfinished,
finds the window as it was, let go still, and a run that goes back to a point of its work finds the
window as it stood there. Durable seats write no files under `cache/window/`; a seat in memory (a
host without the `durable` port, or a fallback when a database cannot be opened) keeps its window
state in `cache/window/<session>.json` in the turn's folder (the session's for a run with no turn),
with copies at points as `cache/window/<session>@<point>.json`, and an earlier build's files there
are still read once on durable seats and written no more.
A rule reads the agent's window by the facts `window.tokens` (its whole next request),
`window.resultTokens` (the results of its calls in it), `window.over` (tokens past its definition's
`sizes.tellTokens`), `window.tell` (its `sizes.tellTokens`), and `window.largest` (its largest held
items with their names and sizes).

**Named past and the net.** In a standing session, `window` also names earlier pieces of the session's
work on the chat's line: `piece:<turn>` and `piece:<turn>..<turn>` (earlier pieces; the piece currently
under way is never let go, answered with `under_way`), `scene:<id>` (every piece of a closed scene,
once the host has told `harness.sessions.sceneClosed`), `thinking:<turn>` (an earlier piece's thinking,
held back from later pieces automatically when `sizes.thinkingCrosses` is `false` and recoverable by
`bring_back`), and `work:<n>..<m>` by 1-based step numbers as well as call ids. Turn-lived shared
windows (`outline`, `play/<name>`, `sandbox`, `told`) from earlier turns on the same line remain
readable by name from later pieces. When a piece crosses `sizes.compactAtWorkTokens` in the middle of
work, or `sizes.compactAtCloseTokens` after a turn's close, Pi Durable's net summarizes the oldest
pieces until the session is back under the mark (giving the session a `net_before` save call first, and
keeping every summarized piece recoverable whole via `bring_back`).

**The `session` tool.** An agent whose `permissions.sessions.*` grants `own` (sessions in its `lane`,
or itself) or `all` can inspect and tend standing sessions through `session` (`.tools/session.md`):
`list` and `read` (`sessions.read`) show what a session holds and its sizes; `let_go` and `handoff`
(`sessions.tidy`) record `rph.window` edits or a `pi.reset` handoff directly on that session's Pi
Durable conversation with zero model calls (telling the session via `{{#hand}}` at its next piece, with
everything recoverable by `bring_back`); `pause` and `let_go_hold` (`sessions.pause`) hold or release
a session before its next request; and `stop` (`sessions.stop`) stops its running piece cleanly.

### The reply draft

One writer serves a turn. The first `write_reply` makes it, from the definition the caller's `writer:`
names; every later call goes on with it, and it still holds what it wrote. Its session's cache is let
go when it ends: at the reply, as any sub-agent not kept, or at the turn's end. `part` names the part a
call writes (letters, digits, `-` and `_`); the writer's text is kept in the turn's reply draft under
it, in the order each part was first asked for, and in the turn's folder as
`output/draft/<nn>-<part>.md` (`nn` its place, from `01`). A part asked for again is written in its
place. A reply written in one piece is one part, named `reply`. Beside them, `cache/draft.json` in the
turn's folder keeps each part's edits and which answer in the lead's work holds it whole, so that a
turn gone on with names each part `reply:<part>` in the lead's window again. The answer gives the part's name, its
place, its file, the writer's handle and the part's text (`tool-notices.md`, `part_written`). `attach`
takes what `delegate` takes; each item is a `given:<name>` thing of the writer's window, which it can
let go, and one handed before with the same text is not handed again. What the writer is sent around
the brief is laid out by `.prompts/reply-part.md`: the draft as it stands for a writer made anew (a
turn gone on with), what was changed in the draft since it last saw it, and the part. `reply_edit`
mends a part in place, a passage (`old`, `new`, `all`) or the whole (`text`), and answers short
(`part_edited`, `part_replaced`): the change where it stands, the part's size and its file, never the
part. Any piece tagged with the turn whose definition holds the right (`permissions.reply.mend` for
`write_reply` and `reply_edit`, `permissions.reply.release` for `reply_release`) may write, mend or
release the turn's reply draft. `write_reply` also takes `beats`, and when `reply.partsAtOnce` is
above 1, parts whose beats stand may be written concurrently. `reply_release` with nothing asked sends
the parts in their order, `reply.partsJoin` blank lines between each two ([settings](settings.md));
with `reply.releaseParts` on, `reply_release { through: "<part>" }` sends parts in order up through
that part (`TurnEvents.partReleased`), locking every released part against later edits. When a turn's
lead is itself a standing session (`standing: true`), `harness.answer` resolves as soon as the reply
goes out while post-release housekeeping and any work owed (`JobsApi.owe`, `say { for: "owed" }`) finish
in the background, ending at `TurnEvents.settled` (`turn_settled`). `live` writes a whole reply on the
same writer, and the draft is not sent.

In a turn in which no `write_reply` named a part, every stretch of the writer, `agent_message` among
them, makes its text the reply's one part, as the writer's last draft was before parts, so a user's
own guidance written for that goes on working. Once a call has named a part, a message to the writer
is a talk and writes no part, but the stretch that answers the writer's own question writes the part
that question left owed. A message to the writer is shown, before its own text, what was changed in
the draft since the writer last saw it.

`reply:<part>` and `reply:*` (the whole draft, as `reply_release` would send it) are names `attach`
takes on `delegate`, `task` and `write_reply`; they give the draft as it stands. In the caller's
window the newest answer that holds a part whole (a `write_reply`, or a `reply_edit` that gave
`text`, whose own call holds it) goes by `reply:<part>`, and the list says how many changes
`reply_edit` made to the part since; an older one is an earlier whole text. The trace tells each
change of a part (`reply_part`), and a draft released names its parts (`Release.parts`). The fact
`reply.parts` counts the draft's parts and names them. A turn gone on with (`TurnRequest.resume`)
reads the parts its folder holds back into its draft, and the first `write_reply` after makes a writer
given them as its own earlier text. Gone on with under `shown: "keep"`, where a live reply had begun to
go out, the turn goes on from what was shown, in the lead's own reply; a draft never sent stays in the
turn's folder and is not sent.

A writer's own `limits:` count per stretch of its work, as a continued sub-agent's do, and the turn's
limits count over all of them: each part a writer is asked for has its own.

### Standing sessions

A definition whose header says `standing: true` is a session of the chat that lives across turns: it
goes on from its own work, remembers the last time, and is handed only what is new. There is one
session for each key: the definition's name (`gm`), or, for an agent that plays someone, the
definition's name and the host's id for whom it plays (`character:c-12`, whether the call named the
character by name or by id). A host gives standing sessions only where it gives the `durable` port
([hosts.md](hosts.md)); without it every start of the definition is an agent of its own, as before.

```markdown
---
name: character
description: Plays one character of the scene, from that character's own memory.
standing: true
tools: [say, window]
given: ["first:file:persistent-workspace/cast.md", "chat:history[-6:]"]
---
You play {{plays}}. Answer as {{plays}} would, from what {{plays}} knows.
```

`delegate`, a piece of `task` and `agent_message` that name such a definition reach its session
rather than start an agent: the call's brief is said to the session and waits for its answer, which
is the call's answer, and `keep` changes nothing. A lead's `delegate {agent: "character", plays:
"Mara", brief: "..."}` reaches Mara's session, the same one `@character:c-12` reaches. A session's own
pieces of its own definition stay agents of their own. Where the host finds nobody by that name
(`NamesPort.played`) or gives no such port, the call starts an agent of its own, as before.

A session works in stretches, one at a time. Words that wake it begin one, recorded under the turn
of the run that caused it (or, for the owner's words, the chat's newest turn); its input is what was
said to it since it last worked, laid out by `.prompts/inbox.md`; the words it ends with answer each
speaker that waited on it; and words that wait for it begin the next. Each stretch is handed its
`given:` items, its opening is made again, and its definition's `run-start` and `run-end` rules run,
as for every run of an agent. What a stretch is handed is part of its work: laid in its input, before
what was said to it, so the stretches after it on its line hold it where it was handed. An item the
session's work on the line holds already with the same text is not handed again; one whose text
changed is handed as it stands now, and the one before it leaves the session's requests, one line in
its place (`.prompts/window.md`, `replaced`), so the session holds each item once. Each item is a
thing of the session's window, `given:<name>`, which its agent lets go and brings back as any other
([The window](#the-window)). The dedup is by item: a definition that wants one view handed again
only when that view changed lists it as an item of its own. Nothing comes before the session's work but its opening.
A view a host gives for a stretch is told the moment
(`AttachMoment.stretch`: the key, whether it is the first, and the turn and time of the stretch its
work goes on from), so it can give what is new since. The agents a stretch starts count their depth
from it, as a lead's do, and run in memory.

A stretch goes on from the session's work as it stands on its turn's line: a swipe takes back what
the session lived in the swiped attempt and what was said to it under that turn, showing the attempt
again brings both back, and a branched chat's sessions begin as the source chat's stood where it
branched. That needs the host's `ChatPort.line` (and `ChatPort.source` for a branch); without them
every turn stands, in the order the session first met it. A restart loses nothing: a stretch it cut
off is kept `cut` with its work, nothing starts by itself, and the next words go on from it.

A job whose agent's definition stands is that session's stretch, caused by the job and counted to
it; its report is the stretch's last words. The owner's words to a session that is idle are a run of
their own (`what: "stretch"` in the live view), with the limits of a job's run.

### Saying and listening

`say` and `listen` are tools of the `agents` family. A definition that does not list them reaches
them through `tool_search`.

`say {to, text, attach?, wait?, wake?, urgent?, for?, leave?}` speaks to a session or into a shared
window. `to` is `@<key>` (`@gm`, and the turn's lead as `@<its definition>` while its run works),
`@<definition>:<words>` (`@character:Mara`, found as `delegate`'s `plays` is), or a shared window's
name. `attach` takes what `delegate`'s does, read when the words are said.

- To a session: its words are submitted as Pi `rph.said` inputs and wake the session, unless `wake: false` makes them a
  payload (`startsRun: false`), which waits for its next stretch and wakes nothing. The call's answer says what became of
  the words (`at_work`, `woken`, `queued`, `window`, or why they were refused). A session at work takes ordinary words
  at its next stretch, `urgent: true` words at its next request, and waited-on words (`wait: true`) at its next request
  whenever its `hearsAtWork` is on, so it can answer a short question mid-piece without ending what it is doing. With
  `wait: true` the call parks durably on `rph.said` for the session's answer, the words its stretch ends with; it ends
  early where the session says something back with `wait` (a question), and the answer after that comes as before. If the
  target's piece fails, both waiting speakers and non-waiting speakers (and the turn's lead) are told that it failed and
  why (`said_failed`, `said_ended`). If the speaker stops while waiting,
  the target's late answer is delivered back to the speaker as passive `rph.said` words (`waited_before`). Without `wait`
  the answer comes back as words said to the speaker.
- Into a window: the words are a numbered line of its conversation (monotonic line ids) and go to its owner and its writers, the
  speaker never among them, as payloads unless `wake: true`. With `wait` the call parks durably and answers once each
  member it woke has ended its stretch, with their words, or early on a member's question into the
  window. A reader of the window is never handed them and never woken: it sees them in the window,
  with what else changed since it last looked.

`listen {from?, until?}` gives the words said to the caller, and into the windows it owns or writes,
that it has not heard (omitting any already-placed `rph.said` entries it consumes so they are never laid twice). `from` names whose; `until` waits until the sessions and `wait: false` helpers it names are idle; with
neither, it parks durably on `rph.heard` for the next words while what the caller woke is at work, and answers at once when
nothing waits and nothing it woke is at work.

`permissions.speak` (or `speaks:` in a markdown header) narrows whom a definition's agents speak to:
`@`-patterns of sessions (`"@character:*"`, `"@gm"`) and window names, `*` standing for any run of
characters (longest match winning in `permissions.speak`, `no` breaking ties). A `say` to anyone it
leaves out is answered with whom the agent speaks to, and reaches nobody. Helpers (`delegate`, `task`)
may speak to sessions and into windows too wherever their `permissions.speak` allows it. `ask_author`
routes in four tiers, persisted across restarts: to the caller when run inside an awaited helper or a
stretch woken with `wait: true`; to the turn's lead when run inside a `wait: false` helper or stretch
of a turn; to the job's first agent inside a job; and to the user (`ApprovalsPort` / live question) in
a turn's lead, a talk, or an owner-woken stretch.

```markdown
---
name: author
description: Leads the turn and asks the GM's session for rulings.
tools: [say, listen, delegate, window]
speaks: ["@gm", "@character:*"]
---
```

Its call `say {to: "@gm", text: "Rule on the jump to the far ledge.", wait: true}` comes back with the
words the GM's stretch ended with.

### Shared windows

A shared window is a text that several agents hold in their own windows ([The window](#the-window)),
each seeing what the others write in it: parts with versions, a conversation, members and a lock. Its name is a path
(`gm/table` is inside `gm`). Its life is the turn, the scene or the chat, and it is read as the line
of the turn it is read at stands: a version written under a swiped turn is off its sibling's line. Its
maker is its owner; writers write and mend its parts; readers read; every member may speak into it
([Saying and listening](#saying-and-listening)), and the user may speak into any window. A member is
`@<key>` (a session), a definition's name (each of its agents), or `*` (every agent of the chat).

The tool `window` (its family `window`) makes and opens them, beside what it does to the agent's
own window:

- `make {name, life, members?, parts?}`: `life` is `turn`, `scene` or `chat`; each member
  `{who, as}`, `as` a `writer` or a `reader`; each part `{name, text}`.
- `open`, `close`: names. An open window stands in the agent's window as one thing, `window:<name>`,
  with a thing for each part and one for its conversation, held, let go and brought back as any
  other; at each request what others wrote or said in it since, and who joined or left, comes after
  the agent's work.
- `lock {name, part?}`, `members {name, add?, remove?}`: the owner's. The owner stays a member.

`window_write {window, part, text}` writes a part whole, `{window, part, old, new, all?}` mends it.
A part that is locked is the owner's alone to write, with a `reason`, kept as an amendment; anyone
else's write is refused, naming the owner. A lead that holds `window` makes the scene's table for the
GM's session to write in and a character's session to read with these arguments:

```json
{ "make": { "name": "gm/table", "life": "scene",
            "members": [{ "who": "@gm", "as": "writer" }, { "who": "@character:c-12", "as": "reader" }],
            "parts": [{ "name": "rulings", "text": "Nothing ruled yet." }] } }
```

`window:<name>` and `window:<name>/<part>` are names `given:`, `opening:` and `attach` take: the
window, or one part, as the agent handed it may read it; an agent that is no member is handed nothing
of it. A window's name may hold `/` (`play/table`, `author/notebook`) and a part's never does, so a
name with `/` is read first as the part after its last `/` of the window before it
(`window:author/notebook/course` is the part `course` of `author/notebook`), and where that hands
nothing, as the window the whole name names (`window:play/table`, `window:play/table/knot`). Under one
window, then, a part hides a window inside it of the same name: name no two alike. The turn's reply
draft is the turn's window `reply` ([The reply draft](#the-reply-draft)): its
owner the lead, its writers the lead's `writer:` and every definition that holds `reply_edit`, its
readers everyone, its parts where the draft keeps them; the reply tools work on it as before.

## Instruction files (`<NAME>.md`)

Plain markdown at a level's root, no header, never filled in: `ALL-AGENTS.md`, `AGENTS.md`, `WORLD.md`,
`SIMULATION.md`, `WRITING.md`, `TURN.md`, `PRESET.md`, or any name a definition's `reads:` gives.

## Skills (`<skills>/<name>/SKILL.md`)

The Agent Skills shape: a header with `name`, `description` and, where it has one, `brief` (a few lines
of what the skill holds and when to load it whole), and a body. Each skill stands before each agent in
one of five ways:

- `listed` (as before there were modes): its name and description are in the index of skills, for an
  agent that can load it (it holds `skill_load`, or `tool_use` with `skills` not out of its reach),
  and the agent loads the body with `skill_load`.
- `always`: its whole text stands in the agent's opening, after the index, for an agent that cannot
  load skills too (a narrator), in the cached front.
- `brief`: its name and its brief (its description where it has none) stand in the agent's opening,
  after the index, in every call; for an agent that can load skills, `skill_load` gives it whole.
- `off`: it is not listed, and `skill_load` answers with `tool-notices.md`'s `skill_off` line.
- `when`: it is not listed, `skill_load` gives it by its name, and a rule that names it puts it before
  the agent.

A skill whose whole text already stands before the agent, `always` for it, put there by a rule that
fired for it in this turn, or given by a workflow's phase it entered ([Workflows](#workflows-workflowsnamemd)),
is not given again: `skill_load` answers with `tool-notices.md`'s `skill_before` line.

What says how it stands, the first that names it: the setting `agents.<definition>.skills`'s entry
for it ([settings](settings.md)), the definition's `skills:` entry for it, the setting's `"*"`, the
header's `"*"`, else `listed`. With neither, every agent is given what it was before. The index and
each skill's whole text are laid out by `.prompts/skills.md` (`listed` and `skills` for the index,
`briefed` for the skills in brief, each with `name`, `brief` and `load` where the agent can load it,
`loaded` for the skills given whole).

## Workflows (`<workflows>/<name>.md`)

A way of working an agent chooses and follows, or that its briefing is handed whole when a situation
holds. Code runs no step of one. Its header holds three fields RPH reads; any other (`modes:`, for a
host's controls) is kept for the host, never reported, never sent. The body is what the agent is sent.

```yaml
---
when: a look-up, a ruling or one character's answer, then write
phases:
  get: Find what the moment needs.
  moment: { line: Play the moment at the table., skills: [sandbox] }
  reply: Write the reply.
situations: [edit, saved-differs]
---
The instructions.
```

- `when`: one line on when it fits. A workflow with it is listed in the index of workflows of an
  agent whose fixed list holds `workflow`.
- `phases`: its phases in order, each a name (lower-case words joined by `-`) and one line, or the line
  and the skills entering the phase gives whole.
- `situations`: the situations that hand it to the briefing of an agent given `briefing`, whole: the
  turn's kind (`new`, `swipe`, `regenerate`, `continue`, `impersonate`), the kind of each thing that
  happened since (`edit`, `delete`, …), and each the host names for the turn in the request's
  `situations` (RPE names `group`, `request`, `prefill`, `no-premise`, `base-older`, `growth`). With
  one of them at hand it comes after the files `stack.added` adds and before the rules whose `turns:`
  name one; `stack.added` and a rule's `turns:` are matched against the same situations.

A file may have both `when` and `situations`. The nearest file of a name is in force;
`stack.off: [workflows/<name>]` switches one off, and a rule's `needs:` may name `workflows/<name>`. A
malformed `when`, `situations` or phase is a problem at its line, and is left out.

**The index.** An agent whose fixed list (`tools:`) holds `workflow` is given, after the skills in its
opening, each workflow in force that has `when`, by name, with that line and its phases' names, laid
out by `.prompts/workflows.md` (`workflows`, each with `name`, `when`, `phases`, the names joined, and
`steps`, each phase with `name`, `line` and `skills`). A lead's session holds the index as it opened,
as it holds the skills: when the workflows in force change within `sessions.openingChangedShare`, its
opening stays cached and a Pi section update lays `.prompts/notices.md`'s `workflows_changed` with the
index as it stands after the briefing; past the share (or on Apply now), its opening is made afresh. A
sub-agent whose run goes on past an edit is told the same after its work so far.

**The tool.** `workflow {"name": "<workflow>"}` gives the workflow's body and its phases, each with its
line (the lines of `.prompts/workflow.md`), and makes it the one the agent follows for the rest of its
run; a workflow its run was given already, or its briefing was handed for a situation, is said to be
before it. `workflow {"phase": "<phase>"}` marks the phase the agent enters, of the workflow it chose
(or of `name` in the same call): the answer gives the phase's line and the whole text of each skill the
phase names that is not before the agent already (`always` for it, put there by a rule this run, or
given by an earlier phase), laid out by `.prompts/skills.md`'s `loaded` block whatever mode the skill
has for it, as a rule's `skills:` gives them; `skill_load` then does not give it again. A name not in
force, or a phase the workflow does not list, is answered with the names there are, and nothing is
recorded. The tool is one of RPH's base tools, in a turn's, a job's and the Files page's lists; an
agent holds it where its definition lists it, or reaches it by `tool_use` (family `workflow`).

**The trace.** A `workflow` record says each choice and each phase entered (`by: chosen`, a phase with
the skills it gave), on the record of the agent that made it, and each workflow a briefing was handed
(`by: situation`, with the situations that hold it).

## Rules (`<rules>/<name>.md`)

A header and a body, the text the rule puts in front of an agent. `.rules/examples/rule-fields.md`
(shipped) shows every field; a rule under `examples/` is listed and never in force.

- `description:`, and `agents:` (`all`, or a list of definitions: it must be there).
- `title:` what the rule is called in a person's words, a short phrase with no full stop: the thinking
  block's line for a rule that fired shows it, the rule's name where there is none.
- `needs:` names the rule is in force only while each is: a rule, an instruction file, or `<kind>/<name>`.
- With no trigger the rule is **always on**: its text joins the stack of the agents it names. `turns:`
  hands it over only in the briefings of those kinds of turn instead.
- At most one **trigger**:
  - `condition:` a JavaScript regular expression, with `scope:` (`text`, `thinking`, `reply`,
    `arguments:<tool>` or `result:<tool>`, a glob, `*` for any), `case: ignore`, `interrupt: never`
    (left out, a match on what is being written stops the call) and `hold: true` (on a tool's
    arguments, the text comes back instead of running the tool).
  - `question:` a yes-or-no question put to a judging model about `scope:` (`text`, `thinking`,
    `reply`), with `judge:` (a connection) and `interrupt: always` (the agent waits for the answer).
    The judging model's prompt is `.prompts/judge.md`.
  - `at:` a moment, `turn-start`, `run-start` (each run of an agent it names: the lead, a sub-agent, a
    piece of `task`, a job's agent, the writer, and the agent of a talk at each message; its text goes
    in with the agent's first call, after what starts it, so the opening a provider's cache holds is
    untouched), `run-end`,
    `before-compaction` or `after-message` (after each message of an agent that made tool calls, its
    text going in with the agent's next call: `fact: limits.left <= 2` warns of the last rounds as
    they come), with or without `fact:` (a test of a named fact) or `command:` (a command of yours
    asked yes or no, once the host switches it on).
  - `every:` a number of turns, with or without `fact:`.
- `repeat:` `once per turn` (left out), `once per session`, `after N turns`, `always`. In a talk,
  each message is a turn of its thread and the thread is its session: `once per turn` gives a
  `run-start` rule's text with every message (it stays in the thread's work, so it is read again with
  each later one), `once per session` with the thread's first message alone. What should stand
  before a talk's agent on every message without piling up in its work is a skill that is `always`
  for it, which stands in its opening.
- `skills:` skills by name (`skills: [combat]`): whenever the rule gives its text, its body (which may
  be empty) is followed by each skill's whole text, laid out by `.prompts/skills.md`'s `loaded`
  block, whatever mode the skill has for the agent. It works with every trigger: an always-on rule
  with `skills:` is another way to say `always`, and `at: run-start` with a `fact:` puts a skill that
  is `when` before an agent while the fact holds.

A rule of a moment or of `every:` speaks to the agent whose moment it is, and not to an agent started
by one of its own definition: a fork of it, or an instance it handed a piece of its work with `task`
or `delegate`. Such an agent is its caller's work, so a reminder of what the caller owes fires for
the caller, at the caller's moments. `run-start` is the one moment such an agent has of its own: every
run starts. A rule that watches what is written, or what a tool is asked or answers, holds for every
agent its `agents:` names, those among them.

The facts a rule can test are RPH's own and the host's; the host's Rules page lists them. A rule's
text shows a fact by its name (its count), `names`, a group under `by` and the fields the fact
declares; inside a block over a list field, a name is first an item's field, which the fact declares
as `<field>.<name>` (`{{#stage.untaken.held}}{{name}}{{/stage.untaken.held}}`). When a run begins,
each name the text shows that nothing gives is reported, with the list it stands in.

## Prompt parts and tool descriptions (`.prompts/<name>.md`, `.tools/<name>.md`)

An optional header (any fields; `description` and `format` are read, and in a tool's file
`arguments`, `doing` and `leaves_out`) and a body that is a template.
A part whose header says `format: lines` holds one `name: text` line per message; a line you delete is
a message that is not shown. Every text RPH sends a model besides your definitions comes from one of
these: the reply contract (`reply-contract.md`, whose header names the reply's tags), the briefing,
the judging model's prompt, the compaction prompt, the tools' answers (`tool-notices.md`) and the rest
of `guidance/.prompts/`. Each tool RPH offers is described by `.tools/<tool>.md`, and a family's guide
by `.tools/<family>.md`, handed over once a session when a search finds the family.

A tool's description says what any call of it needs. What it leaves out (each argument in full, each
operation, worked calls) may stand in a guide of its own, `.tools/<tool>.guide.md`, which no agent is
handed until it asks: `tool_search {"guide": "<tool>"}` gives it whole (for a tool with none, its
description with each argument it takes), and `tool_search {"guide": "<family>"}` a family's guide. A
description whose tool has a guide ends by naming it.

A tool's file may name arguments its readers are not handed: `leaves_out: [who]` in its header, a list
of the tool's own optional arguments. An agent that reads that file for the tool holds the tool
without them: they are not in the schema its requests declare, their words with them, nor in what
`tool_search` shows it of the tool (what a search finds it takes, and the description with each
argument that `{"guide": "<tool>"}` gives for a tool with no guide; a guide file is given as written),
and the size of its fixed list (`tools.fixedTokens`, and what a host is shown of each tool's size)
counts the tool without them. A definition's own file of the tool decides for that definition, as it
does for the words: the general file can leave `who` out, and a definition's own file that does not
name it in `leaves_out` and gives its words in `arguments:` hands it to that definition's agents. A
call that sends a left-out argument anyway runs without it, and its answer ends with the
`tool-notices.md` line `left_out`. A required argument is never left out, and a name that is no
argument of the tool leaves nothing out: each is a problem of the file on the Files page.

`.prompts/own-folder.md` (a lines part) words the line of an agent's opening that names its own
folder: `own_folder`, with the folder as `{{path}}`. It is given, after the guides of the tools'
families, to an agent whose host gives it a folder of its own (`Places.own`) and that holds a file
tool, and to no other; a definition's own `own-folder.md` words it for that definition. Delete the
line and no agent is told its folder.

A host may ship parts RPH does not: `.prompts/tag-check.md` (a lines part) holds the simple turns a
tag check plays on a connection, `ask:` being what each turn asks besides the reply contract.

### Templates

`{{name.path}}` puts a field in; `{{#name}}…{{/name}}` shows its block when the field is there and not
empty (once per item of a list, `{{.}}` the item); `{{^name}}…{{/name}}` when it is absent or empty.
Nothing else. A line that holds only a block's tag leaves no line. A part's own header fields are the
outermost fields.

### A definition's own wording (`.prompts/<definition>/<name>.md`, `.tools/<definition>/<name>.md`, `<rules>/<definition>/<name>.md`)

A definition can have its own wording of any prompt part, tool description or rule: the same file,
one folder down, in a folder named after the definition (`.tools/character/task.md` is how the
`character` agent is told of `task`; `.prompts/character/tool-notices.md` the notices it meets). For
that definition alone:

- Its own file at any level stands over the general file at any level: your general rewrite of
  `.tools/task.md` at the global level does not reach an agent whose definition has its own `task.md`
  shipped. Among its own files, and among the general ones, the nearer level's stands.
- Its own part of lines (`format: lines`) merges line by line over the general one: write only the
  lines that differ, and every other line is the general file's. Its own template stands whole.
- Its own rule stands in place of the rule of that name, for it alone: in its stack where the rule is
  always on, and among the rules a run fires. It is for that definition whatever its `agents:` says.
  Its own rule with no general rule of its name is a rule for that definition alone.
- `stack.off` names it by kind, definition and name (`stack: { off: [tools/character/task] }`); one
  switched off, or one that does not read whole, leaves the general file in force for it.
- Every other agent reads the general file as before. A tool's name never changes, only its words.
- An agent of that definition is given its own wording wherever its text is made: its opening (each
  tool's description and each family's guide, the skills' index), its brief's frame and how what it
  is handed is laid out, what a message to it is given again, the lines its runner sends (`tool-notices`'
  `not_held`, `invalid`, `failed`, `unfinished`, `said` and the rest, `continue-after-rule`,
  `continue-after-break`), and its tools as declared: a tool its definition has its own `.tools/`
  file of is declared with that file's description and each argument's words from its `arguments:`,
  RPH's tools and the host's alike. A lead's session keeps its tools as declared when it opened.
  What a tool itself answers, and a lead's reply contract, are the run's general files.
- `examples` is never a definition's folder: `<rules>/examples/` holds the examples, and an
  `examples/` folder of the other kinds holds nothing that is read.

## Your own tools (`.tools/<name>.json`, `.tools/mcp.json`)

Nothing here runs until the host switches it on (in the folder host, `rph-folder <dir> allow <name>`),
and it waits again once what it runs changes. A manifest and `mcp.json` are read at the shipped and
global levels only: a character's or a chat's tools folder holds tools' descriptions, and a manifest
there is not read and is said on the Files page.

A tool's manifest, one per file, the tool named by the file:

```json
{ "family": "dice", "takes": { "type": "object", "properties": { "sides": { "type": "number" } } }, "command": "python3 /srv/tools/dice.py", "timeout": 10 }
```

- `command`: a command line run as you, the arguments as JSON on its stdin; the JSON it prints is the
  result. Or `address`: an http(s) address the arguments are sent to as a JSON body, with `method`
  (`POST`, `PUT`, `PATCH`) and `headers`, each header naming the secret its value is kept under
  (`{ "Authorization": "weather-token" }`); a value is never written in a file.
- `takes`: a JSON schema of an object; `timeout`: seconds, else `tools.commandTimeoutSeconds` / `tools.httpTimeoutSeconds`.
- Its description for the model is `.tools/<name>.md` where there is one.

MCP servers, `.tools/mcp.json`, every level's (a nearer server replaces a farther one of its name):

```json
{ "servers": {
  "search": { "command": "uvx", "args": ["search-server"], "env": { "API_KEY": "search-key" }, "description": "Searches the web." },
  "notes": { "address": "https://example.org/mcp", "headers": { "Authorization": "notes-token" } } } }
```

A server starts, or is reached, the first time one of its tools is needed once it is switched on; its
tools are named `mcp__<server>__<tool>` (with `mcp__<server>__list_resources` and
`mcp__<server>__read_resource` where the server offers resources, and OAuth 2.1 + PKCE sign-in through
`harness.external.signIn` where an HTTP server asks for it) and found by `tool_search` under the
family of the server's name.

## Moves of shipped files (`moves/<shipper>.yml`)

Each shipper's guidance carries a list of the shipped files and definition names an update moved, laid
at the shipped level under its own name: RPH's `guidance/moves/rph.yml` as `@shipped/moves/rph.yml`, a
host's beside it (RPE's `@shipped/moves/rpe.yml`); two names never replace each other. No agent reads
them; the loader reads `names.agents` so folders, profile rows, rules and session keys kept under an
earlier definition name still resolve to the new one, and the host's update flow reads the whole file.

```yaml
names:          # definitions whose names moved
  agents:
    narrator-lite: narrator
moves:          # whole files that moved: a user's own copy of `from` is offered carried to `to`
  - from: .rules/consent.md
    to: .rules/improvising.md
splits:         # files whose parts moved: said in the update list, never carried
  - from: TURN.md
    into: [workflows/direct.md, workflows/full.md]
added:          # newly shipped files or folders told in the update list
  - .tools/session.md
```

Paths are below the shipped level. A chain is followed (`a` to `b`, then `b` to `c`, carries `a` to
`c`); a loop, a `from` named twice, or a `to` the shipped level does not hold is a problem the Files
page shows, and that entry is offered nothing. Nothing moves before the user says so; RPH's own
`guidance/moves/rph.yml` records `.rules/consent.md` moved to `.rules/improvising.md` and the tools and
prompts added in this patch.

## Hooks (`hooks.yml`)

Your commands, run as you at a moment of a turn, with the moment's JSON on stdin.
`.hooks/examples/hooks.yml` (shipped) explains every moment and is never in force.

```yaml
before-tool:
  - name: log-writes
    command: sh /srv/hooks/log-write.sh
    timeout: 10
```

- Moments: `turn-start`, `before-tool`, `after-tool`, `before-release`, `after-release`, `run-end`,
  `session-close`, `before-compaction`, `job-start`, `job-end`.
- Each hook has a `name`, a `command` exactly as you would type it, and a `timeout` in seconds
  (else `hooks.timeoutSeconds`). The hooks of a moment run one after another, the farthest level's first and
  each file in its order; a nearer hook replaces a farther one of its name; `hooks/<name>` in `stack.off`
  switches one off. A hook runs only once the host has switched it on.
- The input always holds `hook` and `event`, and where the moment has them `scope` and `agent`;
  `before-tool` adds `tool`, `callId`, `args`, and `after-tool` the `result`.
- It answers with JSON on stdout: `{"decision": "block", "reason": "…"}` blocks; `{"context": "…"}`
  adds a line to what is told next; `{"input": {…}}` before a tool gives the arguments the call goes
  with. Exiting with `hooks.blockExit` (2) blocks too, its stderr the reason. Any other failure, an
  answer past `hooks.maxAnswerBytes`, or a timeout blocks nothing and shows in the trace.
- The hooks before a tool run before any call of the model's message runs, so a slow one holds the
  message's other calls. A tool reached through `tool_use` is hooked as itself.

## Sessions

Each scene of a chat is a session; so is each sub-agent's run, each job's and each talk. A session is
kept once in Pi's entries and Pi documents on its chat's database (`rph.session`, `rph.cache`, and
the turn line's Pi conversations, forked natively on swipes and branches; or in memory for the life
of the harness when the host gives no `durable` port). No new `sessions/<session>/<session>.jsonl`
files are written; sessions written by earlier builds (`sessions/<session>/<session>.jsonl` or
legacy `session:<id>` entries) are still read, swiped, and continued seamlessly without modifying or
deleting the earlier file. Each turn's folder still sits beside the session's cache
(`sessions/<session>/turns/<turn>/`: the agents' `queries/`, `scratch/`, `output/` and `cache/`,
and RPH's transcripts, kept requests and `kept-prompt.json`, the turn's prompt as RPH keeps it for
the next turn's comparison, the Prompt page and a job started from the turn; it lasts as long as the
host keeps that part of the turn's folder).
What a turn carries from the turns before it is the request's `carry`: `continuing` (what was done, as
text), `records` (its record of each turn) or `nothing`. A session is compacted only when a call would
not fit, or when you ask (`sessions compact`); the turns a summary stands for are kept, and the summary
can be undone.

The session's cache (`sessions/<session>/cache/`) keeps what holds across a scene's turns: the scratch
files `sessions.carried` names, the prompt map, and the text of each lore entry that activated for a
turn's prompt or that an agent read in full, under its id, in a file named by the hash of its text
(`lore-<id>-<hash>.md`). An entry whose text stands is not written again; a changed text is a file of
its own. The host keeps its own files beside them. The lead's briefing lists what the cache keeps that
the turn's prompt does not hold, each with where it is and its size in tokens (`.prompts/briefing.md`):
an entry the prompt holds is named, with its size, by the prompt map.

A standing session is a root session of its own, `st-<key>`, each character of its key outside
letters, digits, `_` and `-` written `-` (`st-character-c-12`). Its database is the chat's database where the host's
`durable` port places it, and its lines
are kept there as any root session's, each stretch an entry under the last line of the stretch it
goes on from. The database holds the session's work (including each stretch's window in `rph.window`, while still
reading earlier builds' `rph.stretch-window` and `rph.window-text` documents), its stretches, and queued words said to it
or to a turn's lead between runs as Pi `rph.said` input submissions (untaken items left by an earlier build in `rph.inbox`
or the host store's `standing/<chat>/<key>/` are submitted once idempotently; words of a swiped turn are held in an
`rph.said` document on `turnLeft` and re-submitted passively on `turnShown`).

Beside a job's record, the host's store keeps RPH's own record of what the job spent,
`jobs/spent/<job>` (on the folder host `host/user/<hash>/store/jobs/spent/<job>.json`): what its own
agents spent, what its limits counted, and the highest call of each of its agents those hold, written
at once as each of its calls ends. It holds numbers and its agents' names, no text. A job that a
restart cut off goes on from it, its record put right from it where the restart came between the two;
it goes when the job's record goes, with a forget of the session that started the job.

A shared window is kept as files, by its life: a turn's in the turn's folder (`windows/<name>/`), a
scene's in the session's folder (`sessions/<session>/windows/<name>/`), and the chat's in the host's
place for them (`Places.windows`), else in the session's folder as a scene's. Each holds
`record.jsonl` (its making, members, locks and the order of its parts), `versions.jsonl` (each
version of each part, with an amendment's reason) and `said.jsonl` (its conversation), every line
naming the turn it was written in; a turn's window also keeps each part's newest text as
`parts/<nn>-<part>.md`. The reply's record is `windows/reply/` in the turn's folder; its parts stay in
`output/draft/`.
