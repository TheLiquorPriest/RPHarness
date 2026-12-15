// §4.91. Run Pi Durable's bash with only the host's restricted Shell. The ordinary
// environment, inherited variables, spill files, diagnostics and live output must
// not cross this boundary. Chord keeps Pi's tail locally until the exit is known.
import { isAbsolute, normalize, parse } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { OutputBuffer } from "@earendil-works/chord/output";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import type { Shell } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createBashTool } from "@earendil-works/pi-durable/tools";
import type { BashPort, OutsideRequest } from "../../contract";
import { isRecord } from "../../contract/json";
import { LONGEST_TIMER_MS } from "../../external/run";

export async function restrictedBash(port: BashPort, request: OutsideRequest, command: string, check: () => Promise<void>) {
  const restricted = await port.restricted(request);
  if (!restricted) throw new Error();
  const { root, shell } = restricted;
  if (!isAbsolute(root) || normalize(root) !== root || parse(root).root === root || root.includes("\0") || shell instanceof NodeExecutionEnv) throw new Error();

  const { maxBytes, timeoutMs, signal } = request;
  const buffer = new OutputBuffer({ retain: "tail", maxBytes, maxLines: maxBytes });
  // No intermediate display. An executor that samples can retain just the final window.
  const outputWindow = { maxBytes, maxLines: maxBytes, minIntervalMs: timeoutMs, bytesPerSecond: maxBytes };
  const bash = createBashTool({ prepare(execution) {
    execution.inheritEnv = false;
  } });
  // Pi asks to spill its full output even when given a retention window. Pass only
  // the fields the restricted executor needs, never the spill or an ambient env.
  const exec: Shell["exec"] = async (script, options, context) => {
    await check();
    signal.throwIfAborted();
    return shell.exec(script, {
      cwd: root, inheritEnv: false, env: {}, onOutput: options?.onOutput, window: outputWindow,
      ...(options?.timeout === undefined ? {} : { timeout: options.timeout }),
    }, context);
  };
  const api = {
    env: { cwd: root, exec },
    outputWindow,
    output: (chunk, skipped) => { if (!signal.aborted) buffer.push(chunk, skipped); },
    retainedOutput() {
      buffer.end();
      const { text, droppedBytes } = buffer.snapshot();
      return { text, truncated: droppedBytes > 0 };
    },
    diagnostic() {},
  } satisfies Pick<ToolExecutionApi, "outputWindow" | "output" | "retainedOutput" | "diagnostic"> & { env: { cwd: string; exec: Shell["exec"] } };
  // Like the file tools, expose only the Pi API this operation consumes. Longer
  // deadlines use the call's Chord timer, beyond Pi's single-timer range.
  const timeout = timeoutMs <= LONGEST_TIMER_MS ? { timeout: timeoutMs / 1000 } : {};
  const result = await bash.execute({ command, ...timeout }, api as unknown as ToolExecutionApi, withAbortSignal(signal, BACKGROUND_CONTEXT));
  const value = result.kind === undefined ? result.structuredOutput : undefined;
  if (!isRecord(value) || typeof value.output !== "string" || typeof value.truncated !== "boolean" ||
      Buffer.byteLength(value.output) > maxBytes || typeof value.exitCode !== "number" || !Number.isSafeInteger(value.exitCode) || value.exitCode < 0) throw new Error();
  return { exitCode: value.exitCode, output: value.output, truncated: value.truncated };
}
