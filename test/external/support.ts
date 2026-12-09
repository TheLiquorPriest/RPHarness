// What the tests of his commands and servers share: a call's context, words that name the line and its
// fields rather than wording them (so a test holds which line answered, never its text), and the stdio
// fixture server's command line. Everything here is invented.
import { join } from "node:path";
import type { HostTool, Log, ToolCtx, ToolResult } from "../../src/contract";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import type { Words } from "../../src/tools/kit";

export const USER = "fixture-user";

export const quiet: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

/** A line's name and its fields, as the answer's text: `["timed_out",{"tool":"x","seconds":1}]`. */
export const words: Words = (name, fields) => JSON.stringify([name, fields ?? {}]);

/** The line a result answered with, read back from `words`. */
export function lineOf(result: ToolResult): [string, Record<string, unknown>] {
  const first = result.content[0];
  if (first?.type !== "text") throw new Error("The answer has no text.");
  return JSON.parse(first.text) as [string, Record<string, unknown>];
}

export function textOf(result: ToolResult): string {
  return result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

export const secrets = { wordsMost: DEFAULT_SETTINGS.model.wordsMost, secretFloor: DEFAULT_SETTINGS.model.secretFloor };

/** A call's context: the fixture user's, stopped by `signal`. */
export function ctx(signal = new AbortController().signal, onUpdate: ToolCtx["onUpdate"] = () => {}): ToolCtx {
  return { scope: { user: USER, session: "fixture-session" }, agent: { id: "a1", definition: "fixture-lead" }, run: "fixture-run", callId: "fixture-call", signal, onUpdate };
}

/** The tool of that name among a server's, whatever form its name takes. */
export function toolNamed(tools: readonly HostTool[], own: string): HostTool {
  const tool = tools.find((one) => one.name === own || one.name.endsWith(`_${own}`));
  if (tool === undefined) throw new Error(`No tool ${own} among ${tools.map((one) => one.name).join(", ")}.`);
  return tool;
}

/** The command line that starts the stdio fixture server, as his `mcp.json` would write it. */
export const FIXTURE_SERVER = `'${process.execPath}' '${join(import.meta.dir, "fixtures", "mcp-server.ts")}'`;

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether `pid` ends within `ms`. */
export async function ends(pid: number, ms = 3_000): Promise<boolean> {
  for (const until = Date.now() + ms; Date.now() < until; await Bun.sleep(25)) if (!alive(pid)) return true;
  return !alive(pid);
}
