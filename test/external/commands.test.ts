// His commands (§5.4, P15, §16): a command tool and a rule's command, run by the one runner as his
// user, the line exactly as written, the arguments as JSON on its input. What each is answered with,
// in the file's lines (never their wording): its JSON as data, nothing, text that is not JSON, an
// exit code with what it said, an answer past the read limit, a time limit, a stop; one waiting for
// its switch or off runs nothing. Every command, name and value is invented. The commands are real
// processes and the limits are real time: what is held is how the runner meets them.
import { expect, test } from "bun:test";
import type { SwitchesPort, SwitchState } from "../../src/contract";
import { askRuleCommand, callCommandTool } from "../../src/external/command";
import { ctx, lineOf, textOf, USER, words } from "./support";

const ON: SwitchesPort = { state: async () => "on" };

function tool(command: string, more: { args?: Record<string, unknown>; timeoutMs?: number; readMost?: number; signal?: AbortSignal; switches?: SwitchesPort } = {}) {
  return callCommandTool({ tool: "tide_check", command, args: (more.args ?? {}) as never, ctx: ctx(more.signal), timeoutMs: more.timeoutMs ?? 5_000, readMost: more.readMost ?? 1 << 20, switches: more.switches ?? ON, words });
}

test("a command tool reads its arguments as JSON on its input, and its JSON answer is the tool's data", async () => {
  const answered = await tool("cat", { args: { tide: "high", day: 3 } });
  expect(JSON.parse(textOf(answered))).toEqual({ tide: "high", day: 3 });
  expect(answered.error).toBeUndefined();
});

test("a command that answers nothing, or text that is not JSON, is said so", async () => {
  expect(lineOf(await tool("true"))).toEqual(["empty_answer", { tool: "tide_check" }]);
  expect(lineOf(await tool("echo low water"))).toEqual(["not_json", { tool: "tide_check", said: "low water" }]);
});

test("a command that ends with another code is said, with what it wrote to its errors", async () => {
  const failed = await tool("echo 'no chart for that day' >&2; exit 4");
  expect(lineOf(failed)).toEqual(["command_exit", { tool: "tide_check", code: 4, said: "no chart for that day" }]);
  expect(failed.error).toBe(true);
});

test("an answer past tools.maxAnswerBytes is cut and said", async () => {
  expect(lineOf(await tool("yes | head -c 100000", { readMost: 1_000 }))).toEqual(["answer_cut", { tool: "tide_check", bytes: 1_000 }]);
});

test("a command past its time limit is stopped and said", async () => {
  expect(lineOf(await tool("sleep 5", { timeoutMs: 300 }))).toEqual(["timed_out", { tool: "tide_check", seconds: 0.3 }]);
});

test("a command stopped with its run ends as stopped", async () => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 200);
  await expect(tool("sleep 5", { signal: stop.signal })).rejects.toThrow();
});

test("a command waiting for its switch, or switched off, runs nothing", async () => {
  for (const state of ["waiting", "off"] as SwitchState[]) {
    const [line, fields] = lineOf(await tool("echo '{}' > /dev/null; exit 9", { switches: { state: async () => state } }));
    expect(line).toBe("not_switched_on");
    expect(fields["waiting"]).toBe(state === "waiting" ? true : undefined);
  }
});

test("a rule's command answers yes or no, as JSON or as the word; anything else is a failure to show", async () => {
  const ask = (command: string) => askRuleCommand({ rule: "fixture-rule", command, user: USER, input: { moment: "turn-start" }, timeoutMs: 5_000, readMost: 1 << 20, switches: ON });
  expect(await ask("echo yes")).toBe("yes");
  expect(await ask("echo false")).toBe("no");
  expect(await ask(`echo '"yes"'`)).toBe("yes");
  expect(await ask("cat > /dev/null; echo no")).toBe("no");
  expect(typeof (await ask("echo maybe"))).toBe("object");
  expect(typeof (await ask("exit 3"))).toBe("object");
  expect(await askRuleCommand({ rule: "fixture-rule", command: "echo yes", user: USER, input: {}, timeoutMs: 5_000, readMost: 1 << 20, switches: { state: async () => "waiting" } })).toBe("waiting");
});
