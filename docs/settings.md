# Settings

Every setting RPH reads, as a config file writes it (`config.yml` at the global level, or a chat's): a
dotted key is nested YAML (`limits.turn.calls: 40` is `limits:\n  turn:\n    calls: 40`). A nearer
level's value stands over a farther one's. `~` sets none where a setting takes it. A value a setting
does not take is logged and its default holds; a key RPH does not read, in a section where it reads
others, is logged, but the host's own (`Environment.settingKeys`). `<connection>` stands for a
connection's name or id, `<definition>` for an agent definition's name, `<profile>` for a profile's
name, `<selector>` for what a profile's row is for (a definition's name, `lane:<lane>`,
`tier:<tier>` or `*`) and `<key>` for a standing session's key (`gm`, `character:<id>`,
`ensemble:<slug>`; a key with a colon is quoted in YAML: `"character:c-12": { profile: night }`).

Every key follows one convention. Its first part is its group, the section it is shown in. Every part
is lowerCamel. A time or a size ends with its unit (`Ms`, `Seconds`, `Minutes`, `Hours`, `Days`,
`Bytes`, `KiB`, `MiB`, `Chars`, `Tokens`, `Words`, `Lines`, `Feet`), which the Settings page shows
beside the number; under `limits` the names are the things limited (`limits.turn.seconds`). A count
names what it counts. A ceiling is `max<Thing>`, a floor `min<Thing>`; how many run at the same time
is `atOnce`. A value set for one connection is `connections.<connection>.` and the key it stands for
there; one set for one agent, `agents.<definition>.` and its key; one set in a profile's row,
`profiles.<profile>.<selector>.` and its key; one set for one standing session, `standing.<key>.` and
its key.

A host lists these from `rp-harness/helpers` (`SETTINGS`: each key, what it takes, its default, its
name, what it is for, and `file` where it now lives in an agent's or a profile's folder rather than a
level's `config.yml`) and checks a value with `checkSettingValue`; RPE shows the harness settings on
its Settings page, the per-connection ones as tables, a row per connection, and the per-agent and
profile ones on the Files and Profiles pages. What a setting takes is one kind of `SettingTakes`; a
mapping of names each to one of its values (`choices`, as `agents.<definition>.skills` takes them) is
merged by the levels name by name.

Levels: every level where none is named; `shipped, global` means a chat's own file cannot set it.

No setting is capped (§2.1): "Takes" holds only a bound past which a value has no meaning at all. Where
a value past a point still has a meaning, but one to know of, the setting's words end with what happens
past it ("Above 540: …"); `SETTINGS` gives it as `advice`, and the value is taken. Where "Default" says
"as its definition says", a level that sets none leaves the agent's header in force, and `~` is what the
words say after "`~`:".

## `limits`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `limits.turn.calls` | whole ≥ 0 | no limit | all | **Calls in a turn.** Model calls all the agents of one turn may make between them. Below 1: At 0 no call is made, and the turn ends with no reply. |
| `limits.turn.tokensIn` | whole ≥ 0 | no limit | all | **Tokens sent in a turn.** Tokens sent to models across all the agents of one turn. Below 1: At 0 no call can be sent, and the turn ends with no reply. |
| `limits.turn.tokensOut` | whole ≥ 0 | no limit | all | **Tokens written in a turn.** Tokens models write across all the agents of one turn. Below 1: At 0 no answer can be written, and the turn ends with no reply. |
| `limits.turn.seconds` | whole ≥ 0 | no limit | all | **Time for a turn.** Seconds one turn may take, all its agents' work included. Below 1: At 0 the turn ends as it starts, with no reply. |
| `limits.turn.toolRounds` | whole ≥ 0 | no limit | all | **Tool rounds in a turn.** Answers that call tools, across all the agents of one turn; past it the turn's work ends at this limit. Below 1: At 0 the turn's work ends at its first answer that calls a tool. |
| `limits.turn.depth` | whole ≥ 0 | 3 | all | **Sub-agent depth.** How deep sub-agents, a task's pieces among them, may go: at 1 only the lead starts them, at 2 they may start their own, at 0 none is started. |
| `limits.turn.agents` | whole ≥ 0 | no limit | all | **Sub-agents in a turn.** Sub-agents, a task's pieces among them, one turn may start in all. |
| `limits.turn.agentsAtOnce` | whole ≥ 1 | 6 | all | **Sub-agents at once.** Sub-agents of one run at work at the same time; one more waits for a place, first come first served. An agent waiting for those it started holds no place while it waits. |
| `limits.chat.agentsAtOnce` | whole ≥ 1 | 8 | all | **Agents at once in a chat.** Agents of one chat at work at the same time, across its turn, its jobs and its standing sessions, with everything they start; one more waits for a place, first come first served. An agent waiting on another holds no place while it waits. |
| `limits.toolsAtOnce` | whole ≥ 1 | 4 | all | **Tool calls at once for every agent.** An answer's tool calls that run at the same time, for an agent whose definition sets none of its own; one more waits for a place. |
| `limits.repeats` | whole ≥ 1 | 10 | all | **Same call in a row.** The same tool call with the same arguments this many times in a row, with nothing written by any agent between, ends that agent's work at this limit. Below 2: At 1 an agent's work ends at its first tool call. |
| `limits.cachedWeight` | number ≥ 0 | 0.1 | all | **Weight of a cached token.** What a token read again from a provider's cache counts for against every limit on tokens sent: an agent's, a turn's, a job's and a day's; 1 counts it in full. Above 1: Above 1 a token read again from the cache counts for more than one sent anew. |
| `limits.cacheWriteWeight` | number ≥ 0 | 1.25 | all | **Weight of a token written to the cache.** What a token a provider writes to its cache counts for, beside one sent anew: the window tool weighs the write a change to an agent's window costs at it. 1 counts it as one sent anew. |
| `limits.day.tokens` | whole ≥ 0 | no limit | all | **Tokens in a day.** Tokens, sent and written, that all your agents may spend over any 24 hours, turns and jobs alike; past it no call is made. Below 1: At 0 no call is made at all. |
| `limits.minAnswerTokens` | whole ≥ 1 | 256 | all | **Least room for an answer.** Tokens an answer must have left at least, across every limit on tokens written; with less, no call is made and the work ends at the limit. |

## `agents`

What an agent runs on is read from the agents' own folders now (`<agents>/<definition>/`, plus the
shared `_all/`, `_tier.<tier>/` and `_lane.<lane>/` folders, [files.md](files.md)), never from a
level's `config.yml`: `connection`, `model`, `effort`, `cacheRetention`, `deferred`, `jobs.atOnce`,
`as.job.profile` (`agents.<definition>.jobs.profile`), `limits.*` and `sampling.*` in
`<definition>/config.yml` (with scenario overrides under `as.<scenario>.*` and `for.<purpose>.*`);
`skills` in `<definition>/skills.yml`; `hearsAtWork` in `<definition>/agent.yml`; and `sizes.*` in
`<definition>/context.yml`. `SETTINGS` keeps their entries with `SettingDef.file` so a host validates
them with `checkSettingValue` and carries any earlier `config.yml` keys into the folders
(`DefinitionsApi.unread`, `FilesPort.carried`); an uncarried `agents.*` key left in `config.yml` is
logged once and shown as a problem on the Files page.

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `agents.<definition>.connection` | text | as the profile in force, else its definition, says | all | **Connection.** (`<definition>/config.yml`: `connection`.) The connection this agent runs on, by its name or id, in place of the profile's and its definition's; default for your default connection. `~`: as the profile in force, else its definition, says. |
| `agents.<definition>.model` | text | as the profile in force, else its connection's own | all | **Model.** (`<definition>/config.yml`: `model`.) The model this agent is sent on its connection, by the model's id, in place of the profile's and the connection's own. `~`: its connection's own. |
| `agents.<definition>.effort` | off \\| minimal \\| low \\| medium \\| high \\| xhigh \\| max | as the profile in force, its connection's effort setting, else its definition, says | all | **Effort.** (`<definition>/config.yml`: `effort`.) How hard this agent's model reasons, in place of the profile's and its definition's effort: off to max; a level its model does not have is the nearest it has. `~`: its connection's. |
| `agents.<definition>.cacheRetention` | none \\| short \\| long \\| auto | as its connection's, else calls.cacheRetention | all | **Prompt cache retention of an agent.** (`<definition>/config.yml`: `cacheRetention`.) How long a provider is asked to keep the prompts of this agent's calls (none, short, long or auto), in place of its connection's setting and calls.cacheRetention. Without it, those hold; except that an agent that holds no tool, and is neither the lead, the writer nor a standing session, asks for none, since it answers in one call that nothing reads again. Name a retention here to have such an agent's prompt kept all the same. |
| `agents.<definition>.deferred` | on \\| off, or `~` | as its connection's, else calls.deferred | all | **Deferred answers for this agent.** (`<definition>/config.yml`: `deferred`.) Whether this agent's background calls ask for a deferred answer (on or off), in place of its connection's setting and calls.deferred. |
| `agents.<definition>.skills` | names, each off \\| listed \\| brief \\| always \\| when, or `~` | as its definition says | all | **Skills.** (`<definition>/skills.yml`: `skills`.) How each skill stands before this agent, by the skill's name, * for every skill not named: off (not shown, not loaded), listed (in its list of skills), brief (its brief in the agent's opening, its whole text on load), always (its whole text in the agent's opening) or when (loaded by name, or put before it by a rule). Each skill not set here is as its definition says. The levels merge it skill by skill: the nearest that names a skill decides it, and an entry none of the five is passed over. `~`: every skill as its definition says, whatever a farther level sets. |
| `agents.<definition>.hearsAtWork` | yes or no | as its definition says | all | **Hears words waited on while at work.** (`<definition>/agent.yml`: `hearsAtWork`.) On: words that someone waits on reach this agent's session at its next request, while it is at work, so that it can answer a short question without ending what it is doing. Off: such words wait for its next piece of work, as words nobody waits on do. Urgent words reach it at work either way. |
| `agents.<definition>.jobs.profile` | text | no profile of its own | all | **Profile as a job's agent.** (`<definition>/config.yml`: `as.job.profile`.) The profile this agent runs on as a job's first agent: its rows set the agent's connection, model and effort, over the agent's own settings and the profile in force; what its rows leave unset is as for every agent. A name no profile has is no profile. `~`: no profile of its own. |
| `agents.<definition>.jobs.atOnce` | whole ≥ 1 | no limit of its own | all | **Jobs of this agent at once.** (`<definition>/config.yml`: `jobs.atOnce`.) Jobs whose first agent is this agent that run at the same time, across all your chats; a job started past it waits for a place. Jobs at once still counts every job. `~`: no limit of its own. |
| `agents.<definition>.limits.calls` | whole ≥ 0 | as its definition says | all | **Calls.** (`<definition>/config.yml`: `limits.calls`.) Model calls this agent may make in one stretch of its work; past it its work ends at this limit. `~`: no limit. Below 1: At 0 this agent makes no call: its work ends as it starts. |
| `agents.<definition>.limits.tokensIn` | whole ≥ 0 | as its definition says | all | **Tokens sent.** (`<definition>/config.yml`: `limits.tokensIn`.) Tokens this agent's calls may send in one stretch of its work. `~`: no limit. Below 1: At 0 no call of this agent can be sent. |
| `agents.<definition>.limits.tokensOut` | whole ≥ 0 | as its definition says | all | **Tokens written.** (`<definition>/config.yml`: `limits.tokensOut`.) Tokens this agent's model may write in one stretch of its work. `~`: no limit. Below 1: At 0 this agent's model can write nothing. |
| `agents.<definition>.limits.seconds` | whole ≥ 0 | as its definition says | all | **Time.** (`<definition>/config.yml`: `limits.seconds`.) Seconds one stretch of this agent's work may take. `~`: no limit. Below 1: At 0 this agent's work ends as it starts. |
| `agents.<definition>.limits.callTokensIn` | whole ≥ 0 | as its definition says | all | **Tokens sent in a call.** (`<definition>/config.yml`: `limits.callTokensIn`.) Tokens one call of this agent may send, as estimated before it is sent. `~`: no limit. Below 1: At 0 no call of this agent can be sent. |
| `agents.<definition>.limits.callTokensOut` | whole ≥ 0 | as its definition says | all | **Tokens written in a call.** (`<definition>/config.yml`: `limits.callTokensOut`.) Tokens the answer to one call of this agent may take. `~`: no limit. Below 1: At 0 no answer of this agent can be written. |
| `agents.<definition>.limits.callSeconds` | whole ≥ 0 | as its definition says | all | **Time for a call.** (`<definition>/config.yml`: `limits.callSeconds`.) Seconds one call of this agent may take, apart from the wait on a silent answer. `~`: no limit. Below 1: At 0 every call of this agent ends as it starts. |
| `agents.<definition>.limits.toolRounds` | whole ≥ 0 | as its definition says | all | **Tool rounds.** (`<definition>/config.yml`: `limits.toolRounds`.) Answers of this agent that call tools, in one stretch of its work. `~`: no limit. Below 1: At 0 this agent's work ends at its first answer that calls a tool. |
| `agents.<definition>.limits.toolsPerAnswer` | whole ≥ 0 | as its definition says | all | **Tool calls in an answer.** (`<definition>/config.yml`: `limits.toolsPerAnswer`.) Tool calls one answer of this agent may make; the calls past it are answered and not run. `~`: no limit. Below 1: At 0 no tool call of this agent is run. |
| `agents.<definition>.limits.toolsAtOnce` | whole ≥ 1 | as its definition says | all | **Tool calls at once.** (`<definition>/config.yml`: `limits.toolsAtOnce`.) This agent's tool calls of one answer that run at the same time; one more waits for a place. `~`: as limits.toolsAtOnce says. |
| `agents.<definition>.limits.messages` | whole ≥ 0 | as its definition says | all | **Messages after its first answer.** (`<definition>/config.yml`: `limits.messages`.) Messages this agent may be sent after its first answer, as a sub-agent; one past it is answered and the agent is not run. `~`: no limit. |
| `agents.<definition>.sizes.thinkingCrosses` | yes or no | as its definition says | all | **Thinking kept across pieces of work.** (`<definition>/context.yml`: `sizes.thinkingCrosses`.) Whether this agent's own thinking in one piece of its work is laid before it again at its next. On: it goes on holding what it thought. Off: its thinking is kept and comes back by name, and each new piece starts without it. |
| `agents.<definition>.sizes.tellTokens` | whole ≥ 0, or `~` | as its definition says | all | **Window told past.** (`<definition>/context.yml`: `sizes.tellTokens`.) The tokens past which this agent's session is told what it holds and its largest things, once in a turn, so that it can put its own window in order. None: it is never told. An agent that plays a person is told none as shipped: it keeps a scene whole while the scene is open. `~`: never told. |
| `agents.<definition>.sizes.tellAtSceneEnd` | yes or no | as its definition says | all | **Window shown when a scene closes.** (`<definition>/context.yml`: `sizes.tellAtSceneEnd`.) On: when a scene closes, this agent's session is shown once what it holds, each thing with its size, so that it can put the scene down when it has kept what stayed with it. |
| `agents.<definition>.sizes.compactAtCloseTokens` | whole ≥ 0, or `~` | as its definition says | all | **Net at a turn's close.** (`<definition>/context.yml`: `sizes.compactAtCloseTokens`.) The tokens above which, at a turn's close and after the session's own housekeeping, the oldest pieces of this agent's work are summarized until it is under. The session is told first what is about to be summarized. What is summarized is kept whole and comes back by name. None: nothing is summarized at a close. `~`: nothing summarized at a close. |
| `agents.<definition>.sizes.compactAtWorkTokens` | whole ≥ 0, or `~` | as its definition says | all | **Net while at work.** (`<definition>/context.yml`: `sizes.compactAtWorkTokens`.) The same, in the middle of a piece of work. None: older work is summarized in the middle of work only when a request would not fit its model at all. `~`: only when a request would not fit its model. |
| `agents.<definition>.sampling.temperature` | number ≥ 0 | the provider's own | all | **Temperature.** (`<definition>/config.yml`: `sampling.temperature`.) The temperature every call of this agent is made with; unset, its provider's own. Above 2: Most providers take a temperature of at most 2; one that takes less refuses the call. |
| `agents.<definition>.sampling.topP` | number ≥ 0, ≤ 1 | the provider's own | all | **Top P.** (`<definition>/config.yml`: `sampling.topP`.) The top P every call of this agent is made with, where its provider takes one; unset, its provider's own. |
| `agents.<definition>.sampling.topK` | whole ≥ 0 | the provider's own | all | **Top K.** (`<definition>/config.yml`: `sampling.topK`.) The top K every call of this agent is made with, where its provider takes one; unset, its provider's own. |
| `agents.<definition>.sampling.frequencyPenalty` | number | the provider's own | all | **Frequency penalty.** (`<definition>/config.yml`: `sampling.frequencyPenalty`.) The frequency penalty every call of this agent is made with, where its provider takes one; unset, its provider's own. Below -2: Most providers take a frequency penalty from -2 to 2; one that takes less refuses the call. Above 2: Most providers take a frequency penalty from -2 to 2; one that takes less refuses the call. |
| `agents.<definition>.sampling.presencePenalty` | number | the provider's own | all | **Presence penalty.** (`<definition>/config.yml`: `sampling.presencePenalty`.) The presence penalty every call of this agent is made with, where its provider takes one; unset, its provider's own. Below -2: Most providers take a presence penalty from -2 to 2; one that takes less refuses the call. Above 2: Most providers take a presence penalty from -2 to 2; one that takes less refuses the call. |
| `agents.<definition>.sampling.repetitionPenalty` | number ≥ 0 | the provider's own | all | **Repetition penalty.** (`<definition>/config.yml`: `sampling.repetitionPenalty`.) The repetition penalty every call of this agent is made with, where its provider takes one; unset, its provider's own. |

## `profile` and `profiles`

A profile is a named table of rows, each for the agents its selector names, each setting any of an
agent's connection, model and effort; `profile` names the one in force, in the global file for every
chat or in a chat's for that chat alone. Each of the three is resolved on its own, nearest first:

- connection: for a standing session's stretch, the profile its `standing.<key>.profile` names, its
  nearest row that names one; for a job's first agent, the one its `agents.<definition>.jobs.profile`
  names, likewise (a job whose agent stands is its session's stretch: the session's profile first,
  then the job's); `agents.<definition>.connection`; the profile in force, its nearest row that names
  one (the definition's own row, then `lane:<lane>`, `tier:<tier>`, `*`); the definition's `model:`;
  your default connection.
- model: the session's and the job's profiles, as for the connection; `agents.<definition>.model`;
  the profile's nearest row that names one; the connection's own.
- effort: the session's and the job's profiles, as for the connection; `agents.<definition>.effort`;
  the profile's nearest row that names one; `connections.<connection>.effort`; the definition's
  `effort:`; the connection's own.

A row that leaves a field unset, or sets it to `~`, hands it to the next row. A `profile` that names
no table is no profile. A definition whose header has no lane or tier is selected by no `lane:` or
`tier:` row. A connection a run is given outright (a resume's, `calls.refusalFallback`) stands over
all of these, with its own model. `definitions.list` gives, for each definition, the three as they
resolve with where each comes from (`DefinitionRun.from`) and the profile in force
(`DefinitionRun.profile`).

A profile's table is kept as a folder under `.profiles/<slug>/` at the global level
(`Layer.folders.profiles`, [files.md](files.md)), never in `config.yml`: `profile.yml` gives its `name`
(else its folder's name), and each row is a folder (`<definition>/`, `_lane.<lane>/`, `_tier.<tier>/`,
or `_all/` for `*`) holding a `config.yml` of `connection`, `model` and `effort`. Only `profile`
itself — the name of the profile in force — is read from the global or chat `config.yml`; an uncarried
`profiles.*` table left in `config.yml` is reported by `DefinitionsApi.unread`.

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `profile` | text | no profile | all | **Profile.** The profile your agents run by: their connection, model and effort, as its table sets them. Set in your global file for every chat, or in a chat's for that chat alone; a name no profile has is no profile. `~`: no profile. |
| `profiles.<profile>.<selector>.connection` | text | as the profile's next row says | global | **Connection of a profile's row.** (`.profiles/<slug>/<row>/config.yml`: `connection`.) The connection, by its name or id, the agents this row is for run on while the profile is in force (default for your default connection); an agent's own setting stands over it. A row is for an agent definition by its name, lane:<lane>, tier:<tier> or * for every agent; the nearest row that sets it holds: the definition's, its lane's, its tier's, then *. |
| `profiles.<profile>.<selector>.model` | text | as the profile's next row says | global | **Model of a profile's row.** (`.profiles/<slug>/<row>/config.yml`: `model`.) The model, by its id, the agents this row is for are sent on their connection while the profile is in force, in place of the connection's own; an agent's own setting stands over it. |
| `profiles.<profile>.<selector>.effort` | off \\| minimal \\| low \\| medium \\| high \\| xhigh \\| max | as the profile's next row says | global | **Effort of a profile's row.** (`.profiles/<slug>/<row>/config.yml`: `effort`.) How hard the agents this row is for reason while the profile is in force, off to max, over their connection's effort setting and their definition's effort; an agent's own setting stands over it. |

## `standing`

A standing session's profile is kept in `_all/config.yml` under `session.<key>.profile` (`<agents>/_all/config.yml` at the global level for every chat, or at a chat's level for that chat alone), never in a level's `config.yml`. A session's profile stands over its agent's own settings and the profile in force, field by field (see `profile` and `profiles`).

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `standing.<key>.profile` | text | no profile of its own | global, chat | **Profile of a session.** (`<agents>/_all/config.yml`: `session.<key>.profile`.) The profile this standing session runs on, by the session's key (gm, character:<id>, ensemble:<slug>): its rows set the session's connection, model and effort, over the agent's own settings and the profile in force; what its rows leave unset is as for every agent. Set in your global file for every chat, or in a chat's for that chat alone; a name no profile has is no profile. `~`: no profile of its own. |

## `connections`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `connections.<connection>.effort` | off \\| minimal \\| low \\| medium \\| high \\| xhigh \\| max | as each agent's definition says | all | **Effort on a connection.** How hard every agent on this connection reasons, in place of its definition's effort; an agent's own effort setting and the profile in force stand over it. |
| `connections.<connection>.jobs.atOnce` | whole ≥ 1 | no limit of its own | all | **Jobs at once on a connection.** Jobs on this connection that run at the same time. |
| `connections.<connection>.jobs.perDay` | whole ≥ 0 | no limit of its own | all | **Jobs in a day on a connection.** Jobs on this connection that may be started in a day. Below 1: At 0 no job starts on this connection. |
| `connections.<connection>.throttles.requestsPerMinute` | whole ≥ 1 | no limit | shipped, global | **Requests a minute on a connection.** Calls sent on this connection over any minute, across every agent, turn and job; one past it waits for room. |
| `connections.<connection>.throttles.tokensPerMinute` | whole ≥ 1 | no limit | shipped, global | **Tokens a minute on a connection.** Tokens sent and written on this connection over any minute; a call waits for room, and one bigger than the whole minute is not made. |
| `connections.<connection>.throttles.atOnce` | whole ≥ 1 | as every connection | shipped, global | **Calls at once on a connection.** Calls on this connection under way at the same time; one past it waits in line, first come first served. |
| `connections.<connection>.cacheRetention` | none \\| short \\| long \\| auto | as calls.cacheRetention says | shipped, global | **Prompt cache retention on a connection.** How long this connection's provider is asked to keep a prompt, in place of calls.cacheRetention; an agent's own setting stands over it. Without it, calls.cacheRetention holds. An agent that answers in one call (it holds no tool, and is neither the lead, the writer nor a standing session) asks for none whatever this says, unless its own setting names a retention. |
| `connections.<connection>.deferred` | on \\| off, or `~` | as calls.deferred says | shipped, global | **Deferred answers on a connection.** Override for calls.deferred on background work sent over this connection (`on` or `off`, `~` inherits). Turns, talks and waited-on calls are never deferred. |
| `connections.<connection>.thinkingBudgets.minimal` | whole ≥ 1 | as calls.thinkingBudgets.minimal says | shipped, global | **Thinking tokens at minimal effort on a connection.** How many tokens a model on this connection may spend thinking when it is asked for minimal effort, in place of calls.thinkingBudgets.minimal. Without it, calls.thinkingBudgets.minimal holds. |
| `connections.<connection>.thinkingBudgets.low` | whole ≥ 1 | as calls.thinkingBudgets.low says | shipped, global | **Thinking tokens at low effort on a connection.** How many tokens a model on this connection may spend thinking when it is asked for low effort, in place of calls.thinkingBudgets.low. Without it, calls.thinkingBudgets.low holds. |
| `connections.<connection>.thinkingBudgets.medium` | whole ≥ 1 | as calls.thinkingBudgets.medium says | shipped, global | **Thinking tokens at medium effort on a connection.** How many tokens a model on this connection may spend thinking when it is asked for medium effort, in place of calls.thinkingBudgets.medium. Without it, calls.thinkingBudgets.medium holds. |
| `connections.<connection>.thinkingBudgets.high` | whole ≥ 1 | as calls.thinkingBudgets.high says | shipped, global | **Thinking tokens at high effort on a connection.** How many tokens a model on this connection may spend thinking when it is asked for high effort, in place of calls.thinkingBudgets.high. Without it, calls.thinkingBudgets.high holds. The efforts above high are sent this number too. |
| `connections.<connection>.reply.form` | tags \\| two-step | as reply.form says | all | **Reply form of a connection.** The reply form of this connection, in place of the one every connection takes. |
| `connections.<connection>.rules.interrupt` | stop \\| remind | as rules.interrupt says | all | **A stream rule that interrupts, on a connection.** Stop or remind, for one connection whose stopped reply cannot go on cleanly. |

## `usage`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `usage.keptRuns` | whole ≥ 1 | 1000 | shipped, global | **Runs whose usage is kept.** Finished runs whose calls and tokens can still be asked for, a restart between; past it the oldest goes. |

## `jobs`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `jobs.atOnce` | whole ≥ 1 | 4 | all | **Jobs at once.** Jobs that run at the same time, across all your chats; a job started past it waits for a place. |
| `jobs.perDay` | whole ≥ 0 | no limit | all | **Jobs in a day.** Jobs that may be started in a day. Below 1: At 0 no job starts. |
| `jobs.perRun` | whole ≥ 0 | no limit | all | **Jobs one run may start.** Jobs the agents of one run, a turn's or a job's, may start; 0 starts none. |
| `jobs.tokensPerDay` | whole ≥ 0 | no limit | all | **Job tokens in a day.** Tokens, sent and written, that all your jobs may spend in a day; past it no job starts, and a running job stops at its next call. Below 1: At 0 no job starts. |
| `jobs.run.calls` | whole ≥ 0 | no limit | all | **Calls in a job's run.** Model calls all the agents of one job's run may make between them. Below 1: At 0 a job's run makes no call and ends as it starts. |
| `jobs.run.tokensIn` | whole ≥ 0 | no limit | all | **Tokens sent in a job's run.** Tokens sent to models across all the agents of one job's run. Below 1: At 0 a job's run can send no call and ends as it starts. |
| `jobs.run.tokensOut` | whole ≥ 0 | no limit | all | **Tokens written in a job's run.** Tokens models write across all the agents of one job's run. Below 1: At 0 a job's run can write nothing and ends as it starts. |
| `jobs.run.seconds` | whole ≥ 0 | no limit | all | **Time for a job's run.** Seconds one job's run may take. Below 1: At 0 a job's run ends as it starts. |
| `jobs.run.agents` | whole ≥ 0 | no limit | all | **Sub-agents in a job's run.** Sub-agents the agents of one job's run may start in all; 0 starts none. |
| `jobs.keepDays` | whole ≥ 1 | 90 | all | **Days a job is kept.** Days the record of a job is kept; the older ones are removed when the next job starts. |

## `turn`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `turn.lead` | text | the asking agent's own | shipped, global, chat | **The Author.** The definition that leads the chat's turns, the Author: in a job, its connection judges a rule's question where neither the rule nor rules.judge names one. |

## `calls`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `calls.silentAfterSeconds` | whole ≥ 1 | 300 | all | **Silent answer ends after.** Seconds an answer that has begun may go with nothing from its server before it is ended. |
| `calls.unansweredAfterSeconds` | whole ≥ 1 | 300 | all | **Unanswered call ends after.** Seconds a call that has been sent may wait for the first word, thought or tool call of its answer; past them it is called failed, as a call that timed out, and made again as a failed call is. It finds a provider that took the call and went dead; it is no limit on an agent's work, which takes as long as it takes once its answer has begun. |
| `calls.providerWaitSeconds` | whole ≥ 1 | 60 | shipped, global | **Provider wait.** Seconds a provider has to answer a connection's test or list its models. |
| `calls.signInOpenSeconds` | whole ≥ 1 | 600 | shipped, global | **Sign-in stays open.** Seconds a sign-in to a provider stays open for you to finish it. |
| `calls.testRoomTokens` | whole ≥ 1 | 64 | shipped, global | **Test call's room.** Tokens a connection's test call lets its answer take. |
| `calls.maxModelListMiB` | whole ≥ 1 | 8 | shipped, global | **Most of a model list read.** Mebibytes of a server's list of its models that are read; a longer list is refused. |
| `calls.quotedChars` | whole ≥ 0 | 80 | shipped, global | **Address quoted in a refusal.** Characters of a media address that the words of a refused request quote. |
| `calls.signInWordsKeptSeconds` | whole ≥ 0 | 600 | shipped, global | **Failed sign-in's words kept.** Seconds the words of why a sign-in did not finish are kept to be shown. |
| `calls.maxFailureChars` | whole ≥ 1 | 2000 | shipped, global | **Length of failure words.** Characters of a provider's or a call's failure words that are kept; the rest is cut. |
| `calls.minSecretChars` | whole ≥ 1 | 8 | shipped, global | **Length a secret is looked for at.** Characters from which a key or a header's value is taken out of a provider's words wherever it stands; a shorter one is taken out where it stands as a word of its own. A key shorter than this is refused. |
| `calls.retries` | whole ≥ 0 | 2 | shipped, global | **Retries of a failed call.** Times a failed call is made again, whenever in the call it failed, where another try can help and its kind of failure is switched on; its connection's own number stands over this. Each try counts as a call against every limit, and a reply already partly shown goes on from where it stopped. A wait before a try is kept through a restart: the try is made once the wait is over and the run goes on. A call a restart cut off is made again at once as its run goes on, outside these retries and whatever the switches say. A request passed through with no turn is made again only when it failed before any of its answer came. |
| `calls.retryWaitSeconds` | whole ≥ 0 | 1 | shipped, global | **Wait before a retry.** Seconds before a failed call is made again the first time; each wait after it grows by the retry wait growth. |
| `calls.retryWaitGrowth` | number ≥ 1 | 2 | shipped, global | **Retry wait growth.** Each wait before a retry after the first is the one before times this: 2 doubles it, 1 keeps it the same. |
| `calls.maxRetryWaitSeconds` | whole ≥ 0 | 60 | shipped, global | **Longest wait before a retry.** Seconds no wait before a retry goes past, a wait the provider asked for included. |
| `calls.retryWaitAsAsked` | true or false | true | shipped, global | **Wait as the provider asks.** A provider that asks for a wait before the next try (it is busy, or asks to slow down) is waited for so long, up to the longest wait; off, the wait is the one these settings give. |
| `calls.retryOn.connection` | true or false | true | shipped, global | **Retry when the connection breaks.** A call whose connection was refused, reset or cut, or whose stream ended before its answer did, is made again. |
| `calls.retryOn.timeout` | true or false | true | shipped, global | **Retry when a call times out.** A call that timed out, or whose answer went silent for longer than a silent answer may, is made again. |
| `calls.retryOn.overloaded` | true or false | true | shipped, global | **Retry when the provider is busy.** A call the provider turned away as overloaded or asked to slow down is made again. |
| `calls.retryOn.server` | true or false | true | shipped, global | **Retry when the provider's server fails.** A call that met a fault of the provider's server is made again. |
| `calls.retryOn.other` | true or false | true | shipped, global | **Retry on any other failure.** A call that failed in a way none of the kinds above names is made again. No credit, a key refused, a request the provider calls invalid or too long, and a call never sent are never made again; a request the provider refused under its own policy is made again as the retries of a refused call say. |
| `calls.refusalRetries` | whole ≥ 0 | 1 | shipped, global | **Retries of a refused call.** Times a call whose request the provider refused under its own policy is made again as it is, whatever the other retry settings say; each try counts as a call against every limit. Then the run goes on on the connection for refused calls, where one is named, or ends on the refusal. |
| `calls.refusalFallback` | text | none: the run ends on the refusal | shipped, global | **Connection for refused calls.** The connection, by its name or id, a call is made on once the provider refused its request under its own policy and its retries are spent; the rest of that agent's run goes on there, with that connection's own model, and the thinking the first model wrote is not sent to it. None: the run ends on the refusal. |
| `calls.cacheRetention` | none \\| short \\| long \\| auto | auto | shipped, global | **Prompt cache retention.** How long a provider is asked to keep a prompt in its cache: none, short, long or auto. Auto asks the long lifetime of the front that turns share while the chat is in play (its last two turns began within that lifetime of each other) and the short one otherwise, and the short one of what changes each turn; on an API that takes one lifetime for the whole request, the long one while the chat is in play. An agent that answers in one call (it holds no tool, and is neither the lead, the writer nor a standing session) asks for none, unless its own setting names a retention. |
| `calls.thinkingBudgets.minimal` | whole ≥ 1 | the number built in for the model | shipped, global | **Thinking tokens at minimal effort.** How many tokens a model may spend thinking when it is asked for minimal effort, on a model whose provider takes a number of thinking tokens. The number is not added to the room for the reply: what the model thinks and what it writes share that room, so a larger number leaves the reply less. Without a number here, the model is given the one built in for it at that effort. A provider may refuse a number below the least it takes. |
| `calls.thinkingBudgets.low` | whole ≥ 1 | the number built in for the model | shipped, global | **Thinking tokens at low effort.** How many tokens a model may spend thinking when it is asked for low effort, on a model whose provider takes a number of thinking tokens. The number is not added to the room for the reply: what the model thinks and what it writes share that room, so a larger number leaves the reply less. Without a number here, the model is given the one built in for it at that effort. A provider may refuse a number below the least it takes. |
| `calls.thinkingBudgets.medium` | whole ≥ 1 | the number built in for the model | shipped, global | **Thinking tokens at medium effort.** How many tokens a model may spend thinking when it is asked for medium effort, on a model whose provider takes a number of thinking tokens. The number is not added to the room for the reply: what the model thinks and what it writes share that room, so a larger number leaves the reply less. Without a number here, the model is given the one built in for it at that effort. A provider may refuse a number below the least it takes. |
| `calls.thinkingBudgets.high` | whole ≥ 1 | the number built in for the model | shipped, global | **Thinking tokens at high effort.** How many tokens a model may spend thinking when it is asked for high effort, on a model whose provider takes a number of thinking tokens. The number is not added to the room for the reply: what the model thinks and what it writes share that room, so a larger number leaves the reply less. Without a number here, the model is given the one built in for it at that effort. A provider may refuse a number below the least it takes. The efforts above high are sent this number too. |
| `calls.cacheFront` | true or false | true | shipped, global | **Cache mark at the shared front.** A turn's request carries a cache mark at the end of what it shares with the request the session's previous turn sent, so that the next turn reads that front from the provider's cache and does not write it again. On the APIs that take such marks. |
| `calls.cacheWarm` | true or false | true | shipped, global | **Warm read before the cache lapses.** An agent's request is read once more, asked for one token, when its call has run, or it has waited on others, to within the margin of the cache's lifetime: its next call then still reads the cache. A turn's writer is read so between the parts of a reply too, for as long as the reply is not released. The read is traced and counted as its own operation, warm. |
| `calls.cacheWarmMarginSeconds` | whole ≥ 1 | a tenth of the lifetime, ten seconds at least | shipped, global | **Margin of a warm read.** Seconds before the cache's lifetime ends at which the warm read is made. Without it, the model layer's own rule: at nine tenths of the lifetime, ten seconds before its end at least. |
| `calls.cacheWarmWhen` | always \\| pays | always | shipped, global | **When a warm read is made.** Whether every request that asked for a cache is read once more before its cache would lapse, or only where that read costs less than losing the cache would, by the model's prices. Where a model has no known price the read is made. |
| `calls.cacheWarmMinSavingUsd` | number ≥ 0 | 0.05 | shipped, global | **Least saving for a warm read.** US dollars a warm read must be reckoned to save before it is made, where a cache is kept warm only where it pays. |
| `calls.roomMarginTokens` | whole ≥ 0 | 4096 | shipped, global | **Least margin left in the model's window.** Before every request, the most its reply may write is fitted to what the model's window has left after the request as counted and a margin, against a count that came out low. This is the least that margin is, in tokens. |
| `calls.roomMarginShare` | number ≥ 0 | 0.15 | shipped, global | **Margin share of the counted request.** The same margin as a share of the request's counted size: the larger of this and calls.roomMarginTokens is kept, as long as that leaves the reply at least calls.roomMarginLeastReply. One router counts a request up to 12% above its provider's own count, and refuses what would pass the window. |
| `calls.roomMarginLeastReply` | whole ≥ 0 | 32768 | shipped, global | **Reply room before margin share yields.** Where the margin by share would leave the reply fewer tokens than this, only calls.roomMarginTokens is kept, and the reply may write at most this many. |
| `calls.answerLeastTokens` | whole ≥ 1 | 1024 | shipped, global | **Least room left for the answer beside thinking.** Where a model's thinking and its answer share one ceiling, the thinking budget is cut so that at least this many tokens are left for the answer. Where that leaves no budget the provider takes, the call goes without thinking, and the log says so. |
| `calls.thinkingLeastTokens` | whole ≥ 1 | 1024 | shipped, global | **Least room for thinking.** Tokens of thinking a call must have room for beside its answer's least. Where its model's room leaves less, the call goes without thinking, and the log says so once for that connection's model. |
| `calls.pictureFitSeconds` | whole ≥ 1 | 20 | shipped, global | **Time a picture may take to fit.** Seconds one picture may take to be fitted to what a model takes. Past it the picture is left out, with a line in its place that tells the agent. |
| `calls.toolRefusalMinutes` | whole ≥ 0 | 60 | shipped, global | **Native tools tried again after.** Minutes a connection's model that refused native tools is offered them as text; then native tools are tried again. |
| `calls.effortRefusalMinutes` | whole ≥ 0 | 60 | shipped, global | **Refused thinking level tried again after.** Minutes a connection's model that refused a thinking level is sent the next level down it has at once; then the refused level is tried again. |
| `calls.deferred` | true or false | false | shipped, global | **Ask for deferred answers on background work.** On: calls that nobody waits on right away — background jobs and work owed after a turn — ask the provider for a lower-price deferred answer when its connection supports it. Turns, talks and waited-on calls are never deferred. |
| `calls.deferredWaitSeconds` | whole ≥ 1 | 1800 | shipped, global | **Longest wait for a deferred answer.** Seconds a deferred call may wait for its background answer before cancelling at the provider and falling back to a standard immediate request. |
| `calls.deferredWindow` | 15m \\| 1h \\| 24h, or `~` | the provider's default window | shipped, global | **Batch window requested for deferred answers.** Latency window sent to the provider when asking for deferred execution (`15m`, `1h`, or `24h`). `~` asks for deferred execution using the provider's default window. |
| `calls.deferredPollSeconds` | whole ≥ 1, or `~` | the provider's cadence (else 5 seconds) | shipped, global | **Seconds between deferred poll checks.** Seconds between poll checks while waiting on a deferred provider handle. `~` uses the provider's suggested interval (falling back to 5 seconds). |

## `throttles`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `throttles.atOnce` | whole ≥ 1 | no limit | shipped, global | **Calls at once on any connection.** Calls under way at the same time on each connection that sets no number of its own. |

## `embedding`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `embedding.connection` | text | no search by meaning | shipped, global | **Embedding connection.** The connection, by its name or id, that makes the vectors a search by meaning compares; none: nothing is searched by meaning. Its provider must offer embeddings (OpenAI, Google Gemini, Mistral, an OpenAI-compatible server). |
| `embedding.model` | text | none named | shipped, global | **Embedding model.** The model on the embedding connection that makes the vectors, such as text-embedding-3-small; the connection's own chat model makes none. |
| `embedding.batch` | whole ≥ 1 | 64 | shipped, global | **Texts per embedding request.** Texts sent in one request for their vectors; more go in further requests. |
| `embedding.inputTokens` | whole ≥ 1, or `~` | 8000 | shipped, global | **Tokens of one text embedded.** Tokens of one text sent to the embedding model, counted at the setting's characters per token. A longer text is embedded from its start; the text itself is kept whole where it is stored and shown, and the log says which text was cut. Set it to what your embedding model takes of one text, or less: its provider says how much. Where the model still refuses a text for its length, that text is cut to half and sent again. None: each text is sent whole. `~`: each text sent whole. |

## `pictures`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `pictures.connection` | text, or `~` | no pictures | shipped, global | **Connection for pictures.** The connection pictures are drawn on, by its name or id. With none, nothing is drawn and no agent is offered the tool that draws. On a connection whose provider draws none, nothing is drawn and the agent is told so. `~`: no pictures. |
| `pictures.model` | text, or `~` | no pictures | shipped, global | **Image model.** The image model pictures are drawn with, by its id on the connection for pictures. With none, nothing is drawn. `~`: no pictures. |
| `pictures.api` | text, or `~` | as the list of models says | shipped, global | **Image API.** For an image model newer than the list this build knows: which of its provider's ways of drawing it speaks. With none, a model the list does not hold is not drawn with, and the page says which ways could be named. A model the list holds is spoken to as the list says, whatever is set here. `~`: as the list of models says. |
| `pictures.size` | text, or `~` | the model's own | all | **Picture size.** The size asked of the image model for each picture, sent to its provider as written (1K, 2K or 4K on most). It sets what a picture costs. With none, the model's own. `~`: the model's own. |
| `pictures.aspectRatio` | text, or `~` | the model's own | all | **Picture shape.** The shape asked for where the agent names none, as width to height (1:1, 16:9, 3:4), sent to the provider as written. With none, the model's own. `~`: the model's own. |
| `pictures.fromMaxSide` | whole ≥ 1, or `~` | 2000 | all | **Largest side of a picture drawn from.** A picture an agent hands the image model to draw from is made smaller before it is sent where its longer side is past this many pixels. Its file is not changed. Set to none, a picture is sent as large as it is, and a provider that takes none that large refuses the request. `~`: sent as large as it is. |
| `pictures.fromMaxBytes` | whole ≥ 1, or `~` | 4718592 | all | **Largest file of a picture drawn from.** A picture an agent hands the image model to draw from is made smaller before it is sent where it is larger than this many bytes. Its file is not changed. Set to none, a picture is sent at the size it is. `~`: sent at the size it is. |
| `pictures.folder` | text | pictures | all | **Pictures folder.** The folder pictures are kept in: inside the turn's output folder for a picture drawn in a turn, and inside the session's folder for one drawn outside any turn. |
| `pictures.seen` | yes or no | yes | all | **Hand drawn picture back to the agent.** On: a picture is handed back to the agent that asked for it, where its model takes pictures, so that it sees what was drawn; the picture then counts among what it holds until it lets it go. Off: it is given the file's path alone. A call may say otherwise for itself. |
| `pictures.waitSeconds` | whole ≥ 1 | 300 | all | **Wait for a picture.** Seconds one try at drawing a picture may go unanswered. Past them the try has failed, and is made again as a failed call is. |

## `tokens`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `tokens.charsPerToken` | number ≥ 0.01 | 3.2 | all | **Characters per token.** Characters counted as one token when a prompt is measured before its provider counts it: whether a call fits, when to compact, and the trace's figures. Below 1: Below 1 a prompt is measured larger than any provider counts it, so agents compact early and calls look too big to fit. |
| `tokens.ratioCalls` | whole ≥ 1 | 20 | all | **Calls a connection's ratio is taken from.** How many of a connection's last calls the ratio of characters to tokens is taken from. More calls make the count steadier; fewer make it follow a change of model, or of what is being sent, sooner. |
| `tokens.pictureTokens` | whole ≥ 0 | 1372 | all | **Tokens a picture counts as.** What a picture in a request counts as wherever the harness counts before the provider has: when room is made, a reply's room, the limits and the sizes in a window's list. It is the same on every connection, whatever that connection's characters to a token. It decides when room is made, never what is sent. |

## `reply`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `reply.form` | tags \\| two-step | tags | all | **Reply form.** How a connection marks its reply: with tags, or in two steps for a connection that does not keep them. |
| `reply.check.turns` | whole ≥ 1 | 30 | all | **Turns a tag check plays.** Simple turns a tag check plays on a connection to see whether it keeps the reply's tags. |
| `reply.check.kept` | whole ≥ 1 | 28 | all | **Turns that must keep the tags.** Turns of a tag check that must come back with the reply and the intent record in their tags for the connection to be given the tag form; fewer give it the two-step form. |
| `reply.streamAnyway` | names | none | all | **Two-step connections that stream.** Two-step connections whose replies are shown as they are written, not when their message ends. |
| `reply.heldSentences` | whole ≥ 0 | 1 | all | **Sentences held back.** Sentences the reply is held back by while a rule that interrupts covers it, or while the writer of a live reply holds a tool, so a line it writes before calling one does not reach the chat. |
| `reply.tailSentences` | whole ≥ 0 | 3 | all | **Sentences shown again.** Sentences of what was already shown that go with the line an agent goes on under after a rule stopped it. |
| `reply.partsJoin` | whole ≥ 0 | 1 | all | **Blank lines between parts.** Blank lines between two parts of a reply written a part at a time, when its draft is sent as one reply or handed to an agent whole (reply:*); 0 puts each part on the line after the last. |
| `reply.partsAtOnce` | whole ≥ 1 | 1 | all | **Parts of a reply written at once.** How many parts of one reply may be written at the same time. At 1 one writer's session writes them in order, each going on from its own words. Above 1, parts whose beats stand are written at once by sessions of the same writer, each given the same brief of voice and the lines before its part where those exist. None goes on from another's words, so the voice may differ from part to part. |
| `reply.releaseParts` | true or false | false | all | **Release a reply part by part.** Off: a reply goes out whole, when its lead releases it. On: the lead may release a reply of several parts one part at a time, in order, where it judges that nothing still being played can change a part already out. A part once out is not mended by a later read. |
| `reply.leadSampling` | own \\| preset | own | all | **The lead's sampling.** Whether the lead samples as its own model does, or as the chat's preset says. |

## `progress`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `progress.show` | all \\| least | all | all | **Progress lines.** All the progress lines in the chat's thinking block, or the least: only the line that keeps a silent turn alive. |
| `progress.silenceSeconds` | whole ≥ 1 | 60 | all | **Silence before a progress line.** Seconds of nothing shown before a progress line goes to the chat's thinking block. Above 540: Lumiverse ends a generation that has shown nothing for ten minutes: past nine, a silent turn may be cut off before its progress line comes. |
| `progress.thinking` | lines \\| lead \\| all | all | all | **Thinking in the chat.** Whose thinking goes to the chat's thinking block as the model writes it, between the progress lines: lines, the progress lines alone; lead, the lead agent's; all, every agent's of the turn, each stretch under its agent's name. An agent's thinking can hold what the story has not shown yet, and the chat application keeps it with the message. The host is given it a stretch at a time (`ReplySink.thinking`), and a stretch shown keeps the silence's line back. |

## `results`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `results.doorTokens` | whole ≥ 0, or `~` | 6000 | all | **The door on a tool's answer.** The most tokens of a tool's answer, or of a thing attached to words, that are laid before an agent whole. A larger one comes as one line and a short outline: what it is, how large, where the whole is kept, and how to read a part of it, ask a question of it, or put it into a window. A call made with whole: true brings the whole. None: every answer is laid whole, whatever its size. `~`: whole. |
| `results.door.<tool>` | whole ≥ 0, or `~` | the door for every tool | all | **The door on one tool's answers.** The door for the answers of one tool, by the tool's name, in place of the door for every tool. None: this tool's answers are laid whole, whatever their size. As shipped that holds for the tools whose answer is guidance asked for by name, a window's own list and what it brings back, another agent's answer, and a part of the reply as it was written. `~`: whole. |
| `results.doorOutlineLines` | whole ≥ 0, or `~` | 30 | all | **Lines of outline at the door.** The most lines of outline laid under the line that stands for an answer past the door: its headings, its counts, the first line of each part. Where an outline has more, the rest is left out and the line says how many. None: the whole outline is laid. `~`: the whole outline. |
| `results.doorOutlineLineChars` | whole ≥ 0, or `~` | 120 | all | **Characters of an outline line.** The most characters of one line of the outline laid under the line that stands for an answer past the door. A longer line is cut there. None: each line is laid whole. `~`: each line whole. |
| `results.clipChars` | whole ≥ 1 | no ceiling | all | **Length of a tool's answer.** The most characters of a tool's answer, its reports with it, that the model reads, where you set one; without it an answer is cut only where it would not fit the call. The whole answer is kept in a file. |

## `tools`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `tools.search` | whole ≥ 1 | 8 | all | **Tools a search gives.** Tools one tool_search gives when the agent asks for no number. |
| `tools.gap.hits` | whole ≥ 1 | 20 | all | **Hits a gap check takes.** Hits gap_check takes from each place it searches when the agent asks for no number. |
| `tools.perCall` | whole ≥ 1 | 100 | all | **The most one tool call takes.** Messages per `chat_read` or chat attachment page, distinct IDs per `lore_read`, and hits per search source. One ID can yield several readings. Prompt activation and lore attachments send each batch of distinct IDs together without this cap. In RPE, `workers.readSources` limits each set of sources and `workers.readBytes` covers data sent to and from the reader, including repeated passes. Exceeding either can cause the whole read to fail. |
| `tools.partTokens` | whole ≥ 1 | 2000 | all | **A part of a text.** Tokens a part of a lore entry, a message or a file holds when a reading tool is asked for a part (how part) and names no last line. |
| `tools.taskReceiptTokens` | whole ≥ 0, or `~` | 1500 | all | **A piece's receipt.** Tokens of each piece's answer the task tool's answer holds; the whole is kept in a file the receipt names. Where the caller cannot read that file, or without it, each answer is given whole. `~`: whole. |
| `tools.answerReceiptTokens` | whole ≥ 0, or `~` | 1500 | all | **An agent's receipt.** Tokens of a longer answer of an agent to delegate or agent_message that the caller is given; the whole is kept in a file the receipt names. Where the caller cannot read that file, or without it, each answer is given whole. `~`: whole. |
| `tools.reader` | text | reader | all | **The reader.** The agent definition that answers a question a reading tool is asked with: it reads what the tool read, whole, answers once, and nothing of the reading is added to the asker's window. Without it, a question is answered with why it was not. |
| `tools.schemaShownChars` | whole ≥ 0 | 600 | all | **Schema shown with a call that does not fit.** Characters of a tool's schema shown whole in the answer to a call that does not fit it; a longer schema is left out of that answer. |
| `tools.fixedTokens` | whole ≥ 0 | 8000 | all | **Size of an agent's tool list.** Tokens an agent's fixed list of tools, as its requests carry it, should stay under; a list over it is marked in the live view and on the Turn page, and still runs. |
| `tools.commandTimeoutSeconds` | whole ≥ 1 | 30 | all | **Time a command tool may take.** Seconds one of your command tools may run when its manifest names no timeout; past them it is stopped and the agent is told. |
| `tools.httpTimeoutSeconds` | whole ≥ 1 | 30 | all | **Time an HTTP tool may take.** Seconds one of your HTTP tools may wait for its address's answer when its manifest names no timeout; past them the call is given up and the agent is told. |
| `tools.maxAnswerBytes` | whole ≥ 1 | 1048576 | all | **The most read of a tool's answer.** Bounds command and HTTP answers and MCP messages in bytes. The folder host and RPE reject a web search response before parsing if it exceeds the host limit or a smaller call limit. When the call supplies a byte budget, the returned links, titles and snippets together must also fit that budget in UTF-8. Stopping the call ends the wait and discards late results. A provider may continue working after cancellation. Lore and world reads use the host's separate read limits. |

## `codemode`

Code mode: an agent that holds `codemode` writes a script that calls its tools, and is given back what the script printed. Nothing of it runs until the owner of the server switches it on (`code-mode codemode scripts` among the things that run, [hosts](hosts.md)). These bound one script, and a script that began under them keeps them when it is taken up after a restart.

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `codemode.modelCallsAtOnce` | whole ≥ 1 | 4 | all | **Model calls a script makes at once.** Drawings and classifier questions one script may have under way at the same time; more wait their turn. Each connection's own bound on calls at once holds as well. |
| `codemode.scriptSeconds` | whole ≥ 1, or `~` | no deadline | all | **Longest a script runs.** Seconds one script may run, its tool calls and its waits on you included. A script's own first line may set less, never more. None: no bound but the script's own; stopping the turn or the job ends a script at once. |
| `codemode.heapBytes` | whole ≥ 1, or `~` | 268435456 | all | **Memory a script may use.** Bytes of memory one script may use; a script that asks for more fails. None: no bound, and a script that keeps taking memory can bring the whole application down. Below 8388608: With so little, most scripts that handle a tool's answer fail. |
| `codemode.outputChars` | whole ≥ 1 | 16777216 | all | **Most a script prints.** Characters one script may print, pictures counted as their base64 text; a script that prints more fails. |
| `codemode.outputItems` | whole ≥ 1 | 100000 | all | **Most prints of a script.** Calls of text(), image() and console one script may make; a script that makes more fails. |
| `codemode.outputTokens` | whole ≥ 1, or `~` | no budget | all | **Output of a script its agent reads.** Tokens of a script's output that come back to its agent; a longer output keeps its start and its end, and its middle is left out. A script's own first line may set less, never more. None: no bound but the script's own, and a long output is kept and laid as any long answer of a tool is. |
| `codemode.listedTokens` | whole ≥ 0, or `~` | every one listed | all | **Declarations an agent is told for its scripts.** Tokens of declarations, of the tools that give a script data, told to an agent that holds code mode; past it the rest are named in one line with how each is read. None: every one is told. |
| `codemode.storeValueChars` | whole ≥ 1 | 262144 | all | **Largest value a script keeps.** Characters of JSON one value kept with store() may be; store() refuses a larger one in the script, which may catch it and go on. |
| `codemode.storeChars` | whole ≥ 1 | 1048576 | all | **All that scripts keep.** Characters of JSON, keys included, that the scripts of one conversation may keep with store(); store() refuses a value that would pass it, in the script, which may catch it and go on. |

## `mcp`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `mcp.startTimeoutSeconds` | whole ≥ 1 | 30 | all | **Time an MCP server may take to start.** Seconds one of your MCP servers may take to start, or to answer at its address, and list its tools; past them it is stopped and its tools are not offered this time. |
| `mcp.callTimeoutSeconds` | whole ≥ 1 | 60 | all | **Time an MCP tool may stay silent.** Seconds one call of an MCP server's tool may go without a word from its server, an answer or word of its progress; past them the call is given up and the agent is told. A call whose server keeps telling of its progress is not given up. The same time holds for listing and reading a server's resources. |

## `hooks`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `hooks.timeoutSeconds` | whole ≥ 1 | 30 | all | **Time a hook may take.** Seconds one of your hooks may take where hooks.yml names no timeout of its own; past them it is stopped, blocks nothing, and is shown as timed out. |
| `hooks.blockExit` | whole ≥ 1 | 2 | all | **Exit code that blocks.** The exit code with which a hook blocks, its error output as the reason; any other failing code blocks nothing and is shown as failed. |
| `hooks.maxAnswerBytes` | whole ≥ 1 | 1048576 | all | **Most of a hook's answer read.** Bytes read of what a hook answers; an answer past them is cut, blocks nothing, and is shown as failed. |
| `hooks.reasonChars` | whole ≥ 0 | 2000 | all | **Most of a hook's reason kept.** Characters of a hook's error output kept as its reason or as why it failed; the last of them are kept. |

## `rules`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `rules.windowChars` | whole ≥ 1 | the whole text | all | **What a pattern looks at.** Characters a rule's pattern looks at at a time, the newest of what is written and stretches of a tool's arguments or result; none: the whole text. |
| `rules.patternMs` | whole ≥ 1 | 50 | all | **Time a rule's pattern may run.** Milliseconds one rule's pattern may run on one text; past it the run is stopped, counts as no match, and is shown on the Turn page. |
| `rules.interrupt` | stop \\| remind | stop | all | **A stream rule that interrupts.** What a stream rule that interrupts does: stop the call where it matched, or remind the agent after it instead. |
| `rules.judge` | text | the Author's connection | shipped, global | **Connection that judges questions.** The connection that answers a rule's question, by its name or id, where the rule names none. |
| `rules.classifier.connection` | text, or `~` | questions go to the judging model | shipped, global | **Classifier connection.** The connection whose classifier model answers a rule's yes-or-no question, for a fraction of what a chat model's answer costs. A rule that names its own judge is still asked of that judge. `~`: questions go to the judging model. |
| `rules.classifier.model` | text, or `~` | questions go to the judging model | shipped, global | **Classifier model.** The classifier model, on that connection, that answers a rule's question with how likely yes is. Nothing is asked of a classifier until both it and its connection are named. `~`: questions go to the judging model. |
| `rules.classifier.api` | text, or `~` | as the list of models says | shipped, global | **Classifier API.** The API of a classifier model newer than the list of models knows, among those its provider has. `~`: as the list of models says. |
| `rules.classifier.bar` | number 0 to 1 | 0.5 | all | **Classifier bar.** The likelihood, from 0 to 1, at or above which a classifier's answer makes a rule fire. A rule's own bar stands over it. At 0.5 a rule fires where yes is more likely than no. |
| `rules.commandTimeoutSeconds` | whole ≥ 1 | 10 | all | **Time a rule's command may take.** Seconds a rule's command may take to answer yes or no; past them it is stopped and the rule is shown as unable to work, never as a no. |

## `trace`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `trace.requests` | first \\| all \\| none | first | all | **Requests kept.** Which model calls have what they were sent kept in the turn's folder: each agent's first, all of them, or none. |
| `trace.keepRefused` | true or false | true | all | **Refused requests kept.** A request the provider refused under its own policy is kept whole in the turn's folder, beside the requests kept, under a name that says which call of which agent it was: its messages as sent, thinking and tool calls among them, and its tools as declared. The trace's record of the refusal names the file. |

## `live`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `live.backlog` | whole ≥ 1 | 5000 | all | **Live view backlog.** Items of one run a page following it live may have yet to take; past that, the page is cut off and told so, and no run waits on a slow page. |

## `prompt`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `prompt.signatureChars` | whole ≥ 1 | 64 | all | **Start a slice is known by.** Characters at the start of a slice's text that the prompt map keeps, to find the slice again in a later prompt. A map learned under another value is still found. |

## `compaction`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `compaction.reserveTokens` | whole ≥ 0 | 16384 | all | **Room kept for the answer.** Tokens kept free for the answer: a run is compacted when any call of any agent would not fit its model's window less this. |
| `compaction.keepTurns` | whole ≥ 0 | 3 | all | **Turns kept whole.** The newest of a session's earlier turns that a summary never stands for. |
| `compaction.recordsTokens` | whole ≥ 1 | 6000 | all | **Records before folding.** Tokens of records the records mode carries before a compaction folds them into the summary. |
| `compaction.saveCalls` | whole ≥ 1 | 1 | all | **Calls before a compaction.** Model calls the lead makes at the moment before a compaction; the tools of the last of them run, and nothing after them. |
| `compaction.overflowTries` | whole ≥ 0 | 1 | all | **Tries after a too-long refusal.** Times in a row a call the provider refused as too long is made smaller and sent again — by turning large answers into their lines without summarizing where that suffices, or by summarizing older work; past them the run ends as the provider answered. |
| `compaction.keepRecentTokens` | whole ≥ 0 | 20000 | all | **Newest work kept whole.** Tokens of a run's newest calls and results kept as they are when its own older calls are summarized. |
| `compaction.keepRecentShare` | number 0 to 1 | 0.5 | all | **Largest share of room kept whole.** Largest share of a model's room (its window less the reserve) that the newest work kept whole may take when older calls of a run are summarized, so a small-window model still leaves work to summarize. |
| `compaction.backgroundTokens` | whole ≥ 0 | 0 | all | **Tokens ahead for background compaction.** Starts summarizing older calls of a run in the background once a request passes the model's window less the reserve and this many tokens, while the run goes on; 0 switches background compaction off. |

## `sessions`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `sessions.carried` | names | scratch/scene.md | all | **Scratch files a scene keeps.** Files of a turn's scratch/ the session's cache keeps as they stand: each turn starts with the newest on its path, and its own version becomes the standing one at its end. Empty: nothing is carried. |
| `sessions.held` | whole ≥ 0 | 8 | all | **Sessions kept read.** Sessions whose file stays read in memory between their turns, so a turn starts without reading it again; past this many, the one used least recently is let go and read whole when next asked for. |
| `sessions.page` | whole ≥ 1 | 50 | all | **Sessions a page.** Sessions listed in one page of the Sessions page when it asks for no number. |
| `sessions.carriedResultTokens` | whole ≥ 0, or `~` | 300 | all | **A call's answer, carried.** Tokens of one tool call's answer that a session carries into its later turns. A longer answer that a file holds whole is carried by its head, with how much that is of how much and that file; an answer no file holds, a failed call's answer, and every call's arguments and reports, are carried whole. At 0 it is carried by that line alone. `~`: each answer whole. |
| `sessions.maxUnwrittenMiB` | whole ≥ 1 | 64 | shipped, global | **Most session lines held unwritten.** Mebibytes of session lines held in memory, every session's, while their files cannot be written (a full disk, a folder taken away, a host that refuses), to go out with the next write that lands. Past them, a turn or a job whose own session file cannot be written is stopped and ends failed, saying why; what is held stays held. |
| `sessions.openingChangedShare` | number ≥ 0, or `~` | 0.25 | all | **Changed share before remaking an opening.** Share of a lead's new opening block and declared tools that may change before the next turn remakes the opening afresh instead of keeping the cached start and sending each changed part as an update after the briefing. At 0, any change remakes the opening afresh; at none, only Apply now does. `~`: only at Apply now. |

## `durable`

Where a host gives a place for each chat's database (`Environment.durable`), RPH runs its agents on pi durable: every conversation of a chat (its scenes' sessions, its standing sessions, every agent's run, its talks and its jobs) is kept in that one database, stored as it goes and going on after RPH starts again; a job or a talk of no chat has a database of its own. An earlier build's database of a root session is carried into its chat's database at the chat's first open, and never written. These are bounds of the process.

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `durable.idleSeconds` | whole ≥ 0, or `~` | 600 | shipped, global | **A chat's database kept open.** Seconds a chat's database stays open after the last work of any of its sessions ends, so the chat's next turn opens nothing again. The database a job or a talk of no chat has for itself is held to the same. One opened only to be read is let go as soon as the read is done. None keeps every database open while RPH runs. `~`: kept open while RPH runs. |
| `durable.restartLimit` | whole ≥ 1, or `~` | 5 | shipped, global | **Restarts a task may be cut off by.** How many times in a row a piece of stored work (a run, a tool call, a job) may be cut off by RPH stopping before it ends as failed instead of going on. A job that stops RPH each time it goes on would otherwise keep RPH from ever starting. None never ends one for it. `~`: no limit. |
| `durable.closeStepSeconds` | whole ≥ 1 | 10 | shipped, global | **Longest a close waits for a step.** Seconds a close of the application waits for a read or a write of a chat's database that is under way. Past it the database is closed under that step, and the log says so. |
| `durable.resumeJobs` | yes or no | yes | shipped, global | **Jobs go on after a restart.** Whether a job at work when RPH stopped goes on by itself when RPH starts again. Off, it is listed as interrupted, with Resume. |
| `durable.synchronous` | normal \\| full | normal | shipped, global | **How safely each change is written.** normal: what RPH writes survives RPH stopping or crashing, but a power loss or a crash of the machine may lose the last few changes, which may already have been shown. full: nothing is lost to those either, and every change waits on the disk, which is slower. |
| `durable.busyTimeoutMs` | whole ≥ 0, or `~` | 5000 | shipped, global | **Wait for a database's lock.** Milliseconds a write waits on a database while other work of RPH's has it, before it fails. RPH holds each database alone, so a wait is short. None waits for as long as it takes. `~`: no limit. |
| `durable.readerWaitMs` | whole ≥ 0 | 2000 | shipped, global | **Wait for another process on a chat's database.** Milliseconds a run waits where another process has its chat's database open, before it is refused as held. A process that only reads lets go within a few milliseconds; one that writes holds the database for as long as it works. The run's view shows that it waits. |
| `durable.checkpointPages` | whole ≥ 1, or `~` | 1000 | shipped, global | **How much a database's log grows.** Pages of its log a database lets gather before it folds them into itself. A larger value makes writes cheaper and the log larger. A page is as large as the database's own page size. `~`: only at close. |
| `durable.progressMs` | whole ≥ 0 | 100 | shipped, global | **Pace of what is stored as it comes.** Milliseconds between two stored pieces of an answer being written, or of a tool's output, as they come. |
| `durable.persistWithinMs` | whole ≥ 0 | 1000 | shipped, global | **Longest an answer waits to be stored.** Milliseconds a piece of an answer being written may wait in memory before it is stored: about this much of an answer is what a crash may lose. |
| `durable.pageBytes` | whole from 512 to 65536 | 16384 | shipped, global | **Page size of a new chat's database.** Bytes in each page of a chat's database, set when the database is made; one made before keeps its own. A larger page makes a long chat's writes, forgets and copies faster and its file a little larger. SQLite takes a power of two from 512 to 65536. |
| `durable.ownPageBytes` | whole from 512 to 65536 | 1024 | shipped, global | **Page size of a new database of no chat.** Bytes in each page of the database a job or a talk of no chat has for itself, set when the database is made; one made before keeps its own. A small page keeps a database that holds little small. SQLite takes a power of two from 512 to 65536. |
| `durable.carryCommitBytes` | whole ≥ 0 | 1048576 | shipped, global | **Size of one write while earlier databases are carried.** Bytes of an earlier database's records written at once while it is carried into its chat's database. A larger value carries no faster and holds more in memory. At 0 each record is written alone. |
| `durable.carryRoomBytes` | whole ≥ 1048576 | 67108864 | shipped, global | **Memory a carry may take before it is given back.** Bytes the process may grow by, while an earlier build's database is carried into a chat's, before the memory the carry no longer needs is given back. Giving it back stops all work for a moment, so a larger number means fewer such moments and a higher peak. |

## `resume`

Going on with a turn whose run ended unfinished (`harness.resumable`, `TurnRequest.resume`): from where it stood, nothing it finished done again.

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `resume.turns` | yes or no | yes | all | **Turns can be gone on with.** A turn's run that ended without finishing (its model call failed after its tries, it was stopped, it reached one of the turn's limits, or a restart cut it off) is kept so that it can be gone on with from where it stood, on your press: nothing it finished is done again. Off: such a turn can only be played again. |
| `resume.keepHours` | whole ≥ 1, or `~` | none | all | **Keep a turn to go on with for.** Hours a turn's run that ended unfinished can still be gone on with. Without it, until the session's next run, or until the turn is swiped away or deleted. Letting it go deletes nothing. `~`: until the session's next run, or the turn leaves the path. |
| `resume.fromRebuilt` | yes or no | yes | all | **Go on without the thinking.** Where no session database holds a run's work, it can still be gone on with from the session file: its calls, their answers and its text as they were, its thinking lost. Off: such a run can only be played again. |

## `files`

Whether RPH watches the files guidance is loaded from, through the host's watch (`FilesPort.watch`),
so that an agent's check before each request reads nothing where nothing changed. Where the host
gives no watch, or the watch is off, the files are read again before each request. One watch serves
every chat of a user, so only the shipped and global levels set these.

On macOS the [folder host](folder-host.md) defaults to polling. With `files.watchPolling` off,
RPH reads the files again before each request. Turn it on to keep the watch between requests.

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `files.watch` | yes or no | yes | shipped, global | **Watch the guidance files.** Whether RPH watches the files guidance is loaded from, so that a change is noticed as it is made. Off, they are read again before each of an agent's requests. |
| `files.watchIdleSeconds` | whole ≥ 0, or `~` | 600 | shipped, global | **A chat's watch kept after its last run.** Seconds a chat's watch on its files is kept after its last run ends, so that its next run sets none again. None keeps it while RPH runs. |
| `files.watchPolling` | yes or no | no | shipped, global | **Watch where the disk can only be looked at.** Whether a watch is kept where it can only look at the files again and again, as on a network disk or on Windows, which costs a look at every file it covers each time. Off, such files are read again before each of an agent's requests. |

## `talk`

How the user talks with an agent outside a turn (`harness.talk`, `harness.talks`): the Assistant's threads. A thread of no chat reads the shipped and global levels.

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `talk.whileBusy` | steer \\| follow-up | steer | all | **A message while the agent works.** How a message to a thread whose agent is at work joins its work. steer: it goes in with the agent's next call, so the agent reads it at once, in the middle of what it is doing. follow-up: it waits until the agent has finished what it was doing, then the agent goes on with it. |
| `talk.page` | whole ≥ 1 | 50 | all | **Threads a page.** Threads listed in one page of a list of talk threads when the page asks for no number. |
| `talk.entriesPage` | whole ≥ 1 | 100 | all | **A thread's entries a page.** Entries of a talk thread (the user's messages, the agent's words and thinking, its tool calls) in one page of the thread when the page asks for no number. |

## `telemetry`

| Key | Takes | Default | Levels | What it is |
|---|---|---|---|---|
| `telemetry.keepDays` | whole ≥ 0 | 7 | shipped, global | **Days telemetry is kept.** Days the timing record of the work is kept in a file beside each database: when each run, agent, step and model call began and ended, with its tokens and cost, and no text of anything. Older records go as new ones are stored; at 0 none is kept and no file is made. It does nothing where the host keeps telemetry of its own. |
| `telemetry.queuedSpans` | whole ≥ 1 | 10000 | shipped, global | **Finished telemetry records queued.** Finished telemetry records that may wait in memory to be stored, which happens once a second; past it later ones are dropped and counted, and the count is logged when the harness closes. |
| `telemetry.sinkWaitSeconds` | whole ≥ 1 | 10 | shipped, global | **Longest wait for the host's telemetry.** Seconds the harness waits for the host's telemetry to take a record. Past it that record is let go, with whatever waits on it, and the log says so once. An agent's work never waits on it. |
