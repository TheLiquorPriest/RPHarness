// PLAN §4.3. Chord's launcher is for sandbox bundles. Adapt a local TTY
// to the same BridgeTerminal without a sandbox process or a second socket.
import { StringDecoder } from "node:string_decoder";
import type { ReadStream, WriteStream } from "node:tty";
import { BridgeTerminal, TerminalTheme, type Bridge, type BridgeStart, type LauncherMessage } from "@earendil-works/chord/tui";
import type { CatalogClient } from "rp-harness/client";
import type { RpcStreams } from "../../protocols/index.ts";
import { runRphTui } from "./index.ts";

export function createTtyBridge(stdin: RpcStreams["input"], stdout: RpcStreams["output"]) {
  const input = stdin as ReadStream, output = stdout as WriteStream;
  const raw = !!input.isRaw, paused = input.readableFlowing !== true;
  const decoder = new StringDecoder("utf8");
  const start: BridgeStart = { base: "", combined: "", columns: output.columns || 80, rows: output.rows || 24,
    colors: process.env.COLORTERM === "truecolor" ? "truecolor" : "256", mode: "dark", locales: [] };
  const theme = new TerminalTheme({ id: "rph", name: "RPH", mode: start.mode, colors: {
    bg: "#10171d", fg: "#e8eeee", accent: "#74dacf", muted: "#9eacbd",
    warning: "#ffd38a", error: "#ff9292", success: "#8adba7",
  } }, start.colors);
  const keys = new Set<(data: string) => void>();
  const sizes = new Set<(columns: number, rows: number) => void>();
  let listener: ((message: LauncherMessage) => void) | undefined;
  function data(bytes: Buffer | string) {
    const data = typeof bytes === "string" ? bytes : decoder.write(bytes);
    listener?.({ kind: "input", data });
    for (const fn of keys) fn(data);
  }
  function resize() {
    const columns = output.columns || 80, rows = output.rows || 24;
    listener?.({ kind: "resize", columns, rows });
    for (const fn of sizes) fn(columns, rows);
  }
  function close() {
    input.off("data", data);
    output.off("resize", resize);
    keys.clear();
    sizes.clear();
    listener = undefined;
    if (input.isTTY) input.setRawMode(raw);
    if (paused) input.pause();
  }
  const bridge: Bridge = {
    start, onMessage(fn) { listener = fn; },
    send(message) {
      if (message.kind === "write") output.write(message.data);
      else if (message.kind === "exit") close();
      else throw Error("unsupported_tty_message");
    },
    evaluate() { throw Error("no_sandbox"); },
  };
  // SandboxChannel is private to Chord. Only these four public members are
  // consumed by BridgeTerminal. Type-check that seam against its constructor.
  type Channel = ConstructorParameters<typeof BridgeTerminal>[0];
  const channel: Pick<Channel, "start" | "write" | "onInput" | "onResize"> = {
    start, write(data) { bridge.send({ kind: "write", data }); },
    onInput(fn) { keys.add(fn); return () => keys.delete(fn); },
    onResize(fn) { sizes.add(fn); return () => sizes.delete(fn); },
  };
  const terminal = new BridgeTerminal(channel as Channel);
  if (input.isTTY) input.setRawMode(true);
  output.on("resize", resize);
  input.on("data", data);
  input.resume();
  return { ...bridge, terminal, theme, close };
}

export async function direct({ input, output }: RpcStreams, connect: () => Promise<CatalogClient>,
  sessionId: string | undefined, signal: AbortSignal, cancel: () => void) {
  const tty = createTtyBridge(input, output);
  try {
    const catalog = Promise.resolve().then(connect);
    const view = runRphTui({ ...tty, catalog, sessionId, ownsScreen: false, onExit: cancel });
    const stop = () => { void view.close(); };
    input.once("end", stop);
    signal.addEventListener("abort", stop, { once: true });
    try {
      if (signal.aborted || input.readableEnded) stop();
      const code = await view.done;
      await catalog.catch(() => {});
      return code;
    } finally {
      input.off("end", stop);
      signal.removeEventListener("abort", stop);
    }
  } finally { tty.close(); }
}
