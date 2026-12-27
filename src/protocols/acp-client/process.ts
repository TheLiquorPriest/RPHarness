// CONTRACT-SPEC §6.3. Pi MCP's PipeTransport owns NDJSON and framing limits.
// StdioTransport stops its kill timer on pipe close, even if a grandchild
// survives. Track the POSIX group independently and watch for parent EOF.
import { spawn } from "node:child_process";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { McpPipe, McpPipeHandlers } from "@earendil-works/pi-mcp";
import { reapGroup } from "../mcp-client/process-group.ts";
import type { AcpConfig } from "./client.ts";

// Only directories created here may be handed to the crash watchdog for
// recursive cleanup. A caller-supplied cwd is never owned by the process.
export class AcpJail {
  readonly #path: string;
  private constructor(path: string) { this.#path = path; }

  static async open(root: string) {
    const path = await mkdtemp(join(root, "acp-jail-"));
    try {
      await chmod(path, 0o700);
      return new AcpJail(path);
    } catch (error) {
      await rm(path, { force: true, recursive: true });
      throw error;
    }
  }

  static path(jail: AcpJail) { return jail.#path; }
  close() { return rm(this.#path, { force: true, recursive: true }); }
}

// This companion has a separate session and a single parent-held pipe. Even
// SIGKILL of the host delivers EOF. No ACP traffic or credentials reach it.
const watchdog = String.raw`
  const [pid, grace] = process.argv.slice(-2).map(Number);
  let paths = "";
  process.stdin.setEncoding("utf8").on("data", data => paths += data).on("end", () => {
    const fs = require("node:fs");
    const signal = value => {
      try { process.kill(-pid, value); } catch (error) { if (error.code !== "ESRCH") throw error; }
    };
    signal("SIGTERM");
    setTimeout(() => {
      signal("SIGKILL");
      if (paths) {
        const [jail, socket] = paths.trim().split("\n").map(path => JSON.parse(path));
        if (socket) fs.rmSync(socket, { force: true });
        // Only SeatMcp's short-path fallback owns the socket's parent.
        if (socket && /\/rph-acp-[^/]{6}\/s\.sock$/.test(socket)) {
          try { fs.rmdirSync(require("node:path").dirname(socket)); }
          catch (error) { if (error.code !== "ENOENT") throw error; }
        }
        fs.rmSync(jail, { recursive: true, force: true });
      }
    }, grace);
  });
`;

export interface AcpProcess extends McpPipe {
  pid?: number;
  reap(): Promise<void>;
  trackSocket(socket: string): void;
}

export function openAcpProcess(config: AcpConfig, handlers: McpPipeHandlers, grace: number,
  lost: (error: Error) => void, jail?: AcpJail): AcpProcess {
  const { PATH, HOME, TMPDIR, LANG } = process.env;
  const child = spawn(config.command, config.args ?? [], {
    cwd: jail ? AcpJail.path(jail) : config.cwd, detached: true, stdio: ["pipe", "pipe", "ignore"],
    env: { PATH, HOME, TMPDIR, LANG, ...config.env },
  });
  const { pid } = child;
  const exit = Promise.withResolvers<void>();
  let stopping: Promise<void> | undefined;
  const disconnected = () => { if (!stopping) lost(new Error("acp_transport_lost")); };
  child.stdin.on("error", disconnected);
  child.stdout.on("error", disconnected);
  child.stdout.on("data", handlers.onStdout);
  child.stdout.once("end", () => {
    // The pipe can close just before its writer's exit event.
    const timer = setTimeout(disconnected, 25);
    void exit.promise.then(() => clearTimeout(timer));
  });
  child.once("error", error => { exit.resolve(); lost(error); });
  child.once("exit", () => {
    exit.resolve();
    if (!stopping) lost(new Error("acp_process_exited"));
  });

  const guard = pid && pid > 1 ? spawn(process.execPath, ["-e", watchdog, String(pid), String(grace)], {
    detached: true, stdio: ["pipe", "ignore", "ignore"], env: { PATH, TMPDIR },
  }) : undefined;
  const guarded = Promise.withResolvers<void>();
  if (guard) {
    guard.once("error", () => { guarded.resolve(); disconnected(); });
    guard.once("exit", () => { guarded.resolve(); disconnected(); });
    guard.stdin.on("error", disconnected);
    if (jail) guard.stdin.write(JSON.stringify(AcpJail.path(jail)) + "\n");
  }

  function reap() {
    return stopping ??= (async () => {
      try {
        if (pid && pid > 1) await reapGroup(pid, grace);
        await exit.promise;
      } finally {
        child.stdin.destroy();
        child.stdout.destroy();
        if (guard) {
          guard.kill("SIGKILL");
          await guarded.promise;
        }
      }
    })();
  }
  return { pid, trackSocket(socket) { if (jail) guard?.stdin.write(JSON.stringify(socket) + "\n"); }, exited: exit.promise, write: data => child.stdin.write(data),
    closeStdin: reap, close: reap, reap };
}
