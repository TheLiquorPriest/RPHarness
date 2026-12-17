#!/usr/bin/env bun
// PLAN §4.3. Parse only the selected command's options. Keep Pi and Chord
// behind the command boundary so help and the first terminal paint stay cheap.
import { parseArgs } from "node:util";
import type { Readable, Writable } from "node:stream";
import type { RphExecEvent } from "rp-harness/client";

const usage = `rph 2.1.1
  rph serve [--host HOST] [--port PORT] [--worker-mode plugins|prebuilt] [--print-json]
  rph tui [URL] [--session ID]
  rph connect URL [--session ID]
  rph run PROMPT [--url URL] [--session ID] [--json]
  rph exec --json [PROMPT | --prompt TEXT] [--url URL] [--session ID]
           [--timeout-ms MS] [--auto-approve]
  rph migrate DIR [--json]
  rph mcp-serve [--url URL]
  rph acp-serve
  rph --help | --version

Local commands store sessions in --data-dir DIR (default .rph).
Use --faux TEXT once per scripted reply on a local daemon.
Run and exec exit 0 on completion, 2 for a pending decision, 3 on failure.
`;

export type CliIO = {
  stdin?: Readable;
  stdout?: Writable;
  stderr?: Pick<Writable, "write">;
  signal?: AbortSignal;
};
export type Options = {
  dataDir: string; url?: string; session?: string; faux?: string[];
  host?: string; port?: number; workerMode?: "plugins" | "prebuilt";
  prompt: string; json: boolean; autoApprove: boolean; timeout?: number;
};

const string = { type: "string" } as const, boolean = { type: "boolean" } as const;
const definitions = {
  "data-dir": string, host: string, port: string, "worker-mode": string, "print-json": boolean,
  url: string, session: string, prompt: string, "timeout-ms": string, "auto-approve": boolean,
  faux: { type: "string", multiple: true }, json: boolean,
} as const;
const local = ["data-dir", "faux"] as const;
const shared = [...local, "url", "session", "json"] as const;
const flags: Record<string, readonly (keyof typeof definitions)[]> = {
  serve: [...local, "host", "port", "worker-mode", "print-json"],
  tui: [...local, "session"], connect: ["session"],
  run: shared, exec: [...shared, "prompt", "timeout-ms", "auto-approve"],
  migrate: ["json"], "mcp-serve": ["data-dir", "url"], "acp-serve": local,
};

function number(value: string | undefined, min: number, max: number) {
  if (value === undefined) return;
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) throw Error("invalid_number");
  return Number(value);
}

function parse(command: string, args: string[]): Options {
  const { values: v, positionals: words, tokens } = parseArgs({
    args, allowPositionals: true, options: definitions, tokens: true,
  });
  for (const key of Object.keys(v)) {
    if (!flags[command].some(option => option === key)) throw Error("unexpected_option");
  }
  // A positional after --faux on a local server belongs to its reply script.
  if (v.faux && ["serve", "tui", "acp-serve"].includes(command)) {
    const replies: string[] = [];
    words.length = 0;
    for (const token of tokens) {
      if (token.kind === "option" && token.name === "faux") replies.push(token.value!);
      if (token.kind === "positional") (replies.length ? replies : words).push(token.value);
    }
    v.faux = replies;
  }
  const chat = command === "run" || command === "exec";
  const target = command === "tui" || command === "connect";
  if (command === "exec" && !v.json) throw Error("expected_json");
  if ((command === "connect" || command === "migrate") && !words[0]) throw Error("missing_target");
  if (!chat && words.length > Number(target || command === "migrate")) throw Error("unexpected_argument");
  if (words.length && v.prompt !== undefined) throw Error("duplicate_prompt");
  const prompt = v.prompt ?? words.join(" ");
  if (command === "run" && !prompt) throw Error("missing_prompt");
  const workerMode = v["worker-mode"];
  if (workerMode !== undefined && workerMode !== "plugins" && workerMode !== "prebuilt") throw Error("invalid_worker_mode");
  const url = target ? words[0] : v.url;
  if (url !== undefined && (!url || v.faux || v["data-dir"])) throw Error("invalid_remote_options");
  if (v.session === "" || v["data-dir"] === "") throw Error("empty_option");
  return {
    dataDir: command === "migrate" ? words[0] : v["data-dir"] ?? ".rph",
    json: !!(v.json || v["print-json"]), url, prompt, faux: v.faux, session: v.session,
    host: v.host, workerMode, port: number(v.port, 0, 65535),
    timeout: number(v["timeout-ms"], 1, 2147483647), autoApprove: !!v["auto-approve"],
  };
}

export async function runCli(argv: string[], io: CliIO = {}): Promise<number> {
  const [command = "--help", ...args] = argv;
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  if (command === "--help" || command === "-h" || command === "--version") {
    stdout.write(command === "--version" ? "2.1.1\n" : usage);
    return 0;
  }
  const chat = command === "exec" || command === "run";
  const stop = new AbortController();
  const interrupt = () => stop.abort(Error("interrupted"));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const signal = io.signal ? AbortSignal.any([stop.signal, io.signal]) : stop.signal;
  try {
    if (!Object.hasOwn(flags, command)) throw Error("unknown_command");
    const options = parse(command, args);
    if (options.timeout) timer = setTimeout(() => stop.abort(Error("timeout")), options.timeout);
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);
    const streams = { input: io.stdin ?? process.stdin, output: stdout };
    const { execute } = await import("./commands/host.ts");
    return await execute(command, options, streams, signal);
  } catch (error) {
    const reason = signal.aborted ? signal.reason : error;
    const code = reason instanceof Error ? reason.message : "command_failed";
    const event: RphExecEvent = { type: "error", code };
    const json = chat && (args.includes("--json") || command === "exec");
    (json ? stdout : stderr).write(JSON.stringify(event) + "\n");
    return chat ? 3 : 1;
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

if (import.meta.main) process.exitCode = await runCli(process.argv.slice(2));
