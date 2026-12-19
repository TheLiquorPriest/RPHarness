# Run a session from the terminal

The `rph` executable runs the compiled `dist/cli/index.js` entry. From a built checkout you can use `node dist/cli/index.js` in place of `rph`. The supported runtimes are Node.js v22.23+ and Bun 1.4.5+.

## Try a scripted turn

```sh
rph exec --json --data-dir .rph-demo --faux "The station opens at six." --prompt "When does it open?"
```

This starts a local daemon, records a session in PostgreSQL and streams one JSON object per line. Look for `session_started` with a session ID and `done` with the scripted answer. The daemon closes when the command exits. `--faux` supplies a local scripted reply without contacting a model provider. Repeat it for a sequence of replies.

Local commands use `.rph` in the current directory unless you supply `--data-dir DIR`. The first start can take longer while PostgreSQL is set up. See [storage and migration](migration.md) for an external database or existing sessions.

## Keep a daemon running

```sh
rph serve --data-dir .rph-demo --host 127.0.0.1 --port 7892 --print-json
```

The output contains `url`, `wsUrl`, `port` and `pid`. Open `url` for the [web studio](ui-kit.md), or connect from a second terminal.

```sh
rph connect http://127.0.0.1:7892
```

By default the daemon listens on loopback and picks a free port. `--worker-mode prebuilt` selects the packaged workers explicitly. `--worker-mode plugins` uses Chord's plugin builder. The packaged daemon finds the prebuilt worker automatically.

Use a URL to share the running daemon with other clients. Leave `--data-dir` and `--faux` on the command that starts it. Stop the server with Ctrl+C.

## Work in the TUI

`rph tui` opens a local interactive session. `rph tui URL` and `rph connect URL` attach to an existing daemon. Add `--session ID` to reopen a particular session. Reading an idle conversation uses the zero-worker read plane. Sending a message opens a live session worker.

| Command | What happens |
| --- | --- |
| `/sessions`, `/use NUMBER` | Show recent sessions and open one by its list number. `/use ID` also accepts a session ID directly. |
| `/new` | Start a new conversation. |
| `/seat`, `/seat NAME` | List seats and their status, then preview one participant's view. A list number also works. |
| `/room`, `/room NAME` | Show rooms visible to the current seat, then inspect one by name or number. |
| `/fork` | Open a copy-on-write rehearsal of the current session. |
| `/fork list`, `/fork NUMBER` | List sessions for branch switching and open the numbered entry. |
| `/context` | Inspect context for the selected conversation, including entry previews, token counts and dropped items. A seat without a model conversation has no context to inspect. |
| `/thinking` | Expand or collapse recorded thinking. This only changes the display. |
| `/compact` | Request compaction of the current conversation. |
| `/approve`, `/deny` | Answer the pending approval. Type a reply for a pending question. |
| `/abort`, `/quit` | Stop the current run or leave the terminal respectively. |

Use the arrow keys or Page Up and Page Down to scroll. Press Esc to leave a list or seat preview before sending a message. In the [review example](ui-kit.md#create-a-review-session), try `/seat Reviewer` followed by `/room` and compare the result with `/seat Editor`.

## Scripts and exit codes

`rph run "Continue the draft"` prints reply text. Add `--json` to get the event stream. Both `run` and `exec` accept `--session ID` and `--url URL`. Without a session ID they create a session. `rph exec` requires `--json` and accepts a positional prompt or `--prompt TEXT`. Use `--timeout-ms MS` to bound an invocation. `--auto-approve` approves tool requests for that invocation, so reserve it for operations you intend to authorize.

A consumer can read `RphExecEvent` records from stdout. After `session_started`, the stream can contain `delta`, `tool_start`, `tool_end`, `task_graph` and `usage`. A completed turn emits `done`. A pending approval emits `approval_required`. A pending question uses `error` with code `question_required`.

| Exit | Meaning | What to do |
| --- | --- | --- |
| `0` | Done | Read the final answer. |
| `2` | Parked | Reopen the same session and answer the decision. |
| `3` | Failed | Inspect the error code and any recorded session state before retrying. |

## Other entry points

- `rph migrate DIR --json` performs the [read-only SQLite import](migration.md).
- `rph mcp-serve` and `rph acp-serve` expose [stdio protocols](protocols.md). The daemon also serves MCP at `/mcp`.
- `rph --help` prints command syntax. `rph --version` prints the package release version.
