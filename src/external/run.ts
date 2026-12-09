// The command runner every command-running thing shares (§5.4, §16; PlanHarnessCore-2 item 1): a
// hook, a rule's command, a command tool. It runs a command as the server's user, outside RPH's
// process, with JSON on stdin, and reads JSON (or text) from its stdout, no more than it is given to
// read; past its timeout it is ended. It runs nothing the host's switches do not have on for the
// user, asked by its kind, its name and exactly the command line written in his file, so a changed
// line waits again. The line is never built from an agent's arguments or any chat or lore text: it
// comes whole from the file. The environment it runs in is the few names a shell needs to find its
// programs, so no key the process holds reaches it.
//
// On Pi: the command runs through Pi Durable's environment of this machine (`Shell.exec` of a
// `NodeExecutionEnv`, the one the harness makes at its start), as an argv `/bin/sh -c <line>` so
// that the line means what it meant whatever shell Pi would pick for a string. Its input is the
// `stdin` of `exec`, which the patch of Pi Durable this repository carries adds (`patches/`). Pi
// keeps stdout and stderr apart (`onOutput`'s `stream`), ends the command's whole process group at
// its time limit or a stop, and gives a program killed by a signal 128 + its number; work the command
// leaves in the background is left running after its own exit, as before, and a child that keeps its
// output open no longer holds the call. What stays the runner's own: the switch, the line as
// written, the nine names, the cut at the read limit (Pi has a tail window and a spill file, neither
// of which keeps a command's first bytes), and the reading of its answer.

import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { Shell } from "@earendil-works/pi-durable/env";
import type { JsonValue, SwitchableKind, SwitchesPort, SwitchState } from "../contract";

/** What a command run is asked. */
export interface CommandRun {
  /** The command line, exactly as written in his file. */
  command: string;
  /** The thing as the switches know it: its kind and its name; its target is `command`. */
  kind: SwitchableKind;
  name: string;
  /** The user whose file names it, and whose switches must have it on. */
  user: string;
  /** Sent on stdin as JSON; nothing is sent where it is absent. */
  input?: JsonValue;
  /** Milliseconds it may run; then it is killed. */
  timeoutMs: number;
  /** The most bytes read of its stdout; past them it is cut and killed. */
  readMost: number;
  /** The folder it runs in; the process's own where absent. */
  cwd?: string;
  /** Stops it: the run it is part of was stopped. It is killed, and what it wrote so far is read. */
  signal?: AbortSignal;
}

/**
 * How a run went. `off`/`waiting`: not run, as the switches say. `failed`: it could not be started.
 * `ran`: its exit code, its stdout as JSON where it parses (`output`) and as text, whether it was cut
 * at the read limit, its stderr's end, and how long it took; `timedOut`: killed at its timeout.
 */
export type CommandResult =
  | { status: Exclude<SwitchState, "on"> }
  | { status: "failed"; why: string }
  | { status: "ran"; exit: number | null; output?: JsonValue; text: string; cut: boolean; timedOut: boolean; stderr: string; ms: number };

/** The characters of a command's stderr kept: its end, where the reason a command failed is usually written. */
const STDERR_KEPT = 2_000;

/** The names of the environment a command runs with: enough for a shell to find programs and a home, and no value of the server's own. */
const PASSED = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "TZ"] as const;

function environment(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of PASSED) {
    const value = process.env[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** The longest a timer can wait (2³¹ − 1 milliseconds); Pi's `exec` refuses a timeout past it. A time limit longer than that is no limit at all. */
export const LONGEST_TIMER_MS = 2_147_483_647;

/** What a command runs through: the environment of this machine, and the host's switches. */
export interface RunnerDeps {
  switches: SwitchesPort | undefined;
  shell: Shell;
}

/** Runs a command, as `CommandRun` says, once the switches have it on for the user. */
export async function runCommand(run: CommandRun, deps: RunnerDeps): Promise<CommandResult> {
  // Without the host's registry, everything that runs a command is off.
  const state: SwitchState = deps.switches === undefined ? "off" : await deps.switches.state(run.user, { kind: run.kind, name: run.name, target: run.command });
  if (state !== "on") return { status: state };
  const started = performance.now();
  // The runner's own stop: the read limit reached. The run's stop ends it the same way.
  const cutter = new AbortController();
  const signal = run.signal === undefined ? cutter.signal : AbortSignal.any([run.signal, cutter.signal]);
  const decoder = new TextDecoder();
  let text = "";
  let read = 0;
  let cut = false;
  let stderr = "";
  let stderrRead = 0;
  const result = await deps.shell.exec(
    ["/bin/sh", "-c", run.command],
    {
      env: environment(),
      inheritEnv: false,
      ...(run.cwd !== undefined ? { cwd: run.cwd } : {}),
      ...(run.input !== undefined ? { stdin: JSON.stringify(run.input) } : {}),
      ...(run.timeoutMs <= LONGEST_TIMER_MS ? { timeout: run.timeoutMs / 1000 } : {}),
      onOutput: (chunk, _context, { stream }) => {
        const bytes = Buffer.byteLength(chunk);
        if (stream === "stderr") {
          // Its stderr is read up to the same limit, and its end kept.
          if (stderrRead >= run.readMost) return;
          stderrRead += bytes;
          stderr = (stderr + chunk).slice(-STDERR_KEPT);
          return;
        }
        if (cut) return;
        if (read + bytes <= run.readMost) {
          text += chunk;
          read += bytes;
          return;
        }
        // Past the read limit: what fits is kept, to the last whole character, and the command is ended.
        text += decoder.decode(Buffer.from(chunk).subarray(0, run.readMost - read), { stream: true });
        read = run.readMost;
        cut = true;
        cutter.abort();
      },
    },
    withAbortSignal(signal, BACKGROUND_CONTEXT),
  );
  let exit: number | null = null;
  let timedOut = false;
  if (result.ok) exit = cut ? null : result.value.exitCode;
  else if (result.error.code === "timeout") timedOut = true;
  else if (result.error.code !== "aborted") return { status: "failed", why: result.error.message };
  let output: JsonValue | undefined;
  try {
    output = text.trim() === "" ? undefined : (JSON.parse(text) as JsonValue);
  } catch {
    output = undefined;
  }
  return { status: "ran", exit, ...(output !== undefined ? { output } : {}), text, cut, timedOut, stderr, ms: Math.round(performance.now() - started) };
}

