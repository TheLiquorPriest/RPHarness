// A fork (series 1.2's plan, its section 7.3): a piece of `task` with `fork: true` is an instance of
// the caller's own definition that starts from the caller's request as it stands. Its first request
// is the caller's last, byte for byte, up to the answer that made the call, each call of that answer
// answered in the file's words, then its brief; it names the caller's session to the provider's
// cache, and works in a session of its own. A fork of another definition is answered with why.
// Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import { promptTokens } from "../../src/model/tokens";
import { CHARACTER, CHAT, definition, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LEAD = definition("lead", { model: "lead-model", tools: ["task", "file_read"] }, "Fixture lead: you run the turn.");
const LEDGE = "The far ledge is twenty feet off, wet basalt.\n";

function results(messages: readonly Message[]): string[] {
  return messages.filter((message) => message.role === "toolResult").map(textOf);
}

test("a fork's first request is its caller's last, byte for byte, up to the answer that made the call: every call of that answer answered, then its brief; it names its caller's session to the cache and keeps its own", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, [`chats/${CHARACTER}/${CHAT}/persistent-workspace/ledge.md`]: LEDGE },
    models: {
      "lead-model": [
        { pieces: [{ call: "file_read", args: { path: "persistent-workspace/ledge.md" }, id: "r-1" }] },
        { pieces: [{ text: "Two looks at it." }, { call: "file_read", args: { path: "persistent-workspace/ledge.md" }, id: "r-2" }, { call: "task", args: { pieces: [{ brief: "Look at the ledge again, as if for the first time.", fork: true, name: "again" }] }, id: "t-1" }] },
        { pieces: [{ text: "It is too far." }] },
        { pieces: [{ text: "Settled." }] },
      ],
    },
  }));

  const outcome = await (await s.play("She eyes the far ledge.")).done;

  expect(outcome).toMatchObject({ status: "done", text: "Settled." });
  const [, last, fork, after] = s.models["lead-model"]!.requests;
  // Byte for byte the caller's last request, its tools as declared, then the answer that made the call.
  expect(fork!.messages.slice(0, last!.messages.length)).toEqual(last!.messages);
  expect(JSON.stringify(fork!.messages.slice(0, last!.messages.length))).toBe(JSON.stringify(last!.messages));
  expect(fork!.tools).toEqual(last!.tools);
  const rest = fork!.messages.slice(last!.messages.length);
  expect(rest.map((message) => message.role)).toEqual(["assistant", "toolResult", "toolResult", "user"]);
  expect(rest[0]).toEqual(after!.messages[last!.messages.length]!);
  // Each call of that answer is answered: the one that started it says so, the other went to its caller.
  expect(results(rest)).toEqual(["This call's answer went to the agent that made it, not to you.", "This is the call that started you, a fork of the agent that made it. What follows is your own task."]);
  expect(textOf(rest[3]!)).toContain("You are a fork: everything above this message is your own work up to the call that started you, and this one task is yours.");
  expect(textOf(rest[3]!)).toContain("Look at the ledge again, as if for the first time.");
  // The provider's cache knows it by its caller's session; its trace and its file by its own.
  expect(fork!.options.sessionId).toBe(last!.options.sessionId);
  const started = s.trace.of("agent_started");
  const lead = started.find((record) => record.event.operation === "lead")!;
  const piece = started.find((record) => record.event.operation === "task")!;
  expect(piece.agent).toMatchObject({ id: "lead-1", definition: "lead", parent: lead.agent!.id });
  expect(piece.event.session).not.toBe(lead.event.session);
  // Its caller reads its receipt.
  expect(results(after!.messages).at(-1)).toContain("lead-1 (again) made 1 model calls");
  expect(results(after!.messages).at(-1)).toContain("It is too far.");
});

test("a fork is of its caller's own definition: one that names another is answered with why, and nobody is started", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/gm.md": definition("gm", { model: "gm-model", tools: [] }, "Fixture GM.") },
    models: {
      "lead-model": [{ pieces: [{ call: "task", args: { pieces: [{ brief: "Rule on the jump.", agent: "gm", fork: true }] }, id: "t-1" }] }, { pieces: [{ text: "Settled." }] }],
      "gm-model": [],
    },
  }));

  await (await s.play("She jumps.")).done;

  const answer = s.trace.of("tool_ended").find((record) => record.event.callId === "t-1")!.event.result;
  expect(textOf(answer)).toBe("0 of 1 pieces were started; each came back as follows.\n\ngm was not started: a fork is of your own definition, lead.");
  expect(answer.error).toBe(true);
  expect(s.trace.of("agent_started").filter((record) => record.event.operation === "task")).toEqual([]);
});

test("a fork is started against its first request, its caller's work up to the call among it: one token past its room it is not started and its caller is told the sizes, at its room it is", async () => {
  const LEAD = definition("lead", { model: "lead-model", tools: ["task", "file_read"] }, "Fixture lead: you run the turn.");
  const LEDGE = "The far ledge is twenty feet off, wet basalt, and the tide is coming in under it.\n".repeat(160);
  const run = async (reserve?: number) => {
    const s = (open = await stage({
      files: { ".agents/lead.md": LEAD, [`chats/${CHARACTER}/${CHAT}/persistent-workspace/ledge.md`]: LEDGE },
      ...(reserve !== undefined ? { compaction: () => ({ reserveTokens: reserve, overflowTries: 1, keepRecentTokens: 20_000, keepRecentShare: 0.5, backgroundTokens: 0, saveCalls: 0 }) } : {}),
      models: {
        "lead-model": [
          { pieces: [{ call: "file_read", args: { path: "persistent-workspace/ledge.md", whole: true }, id: "r-1" }] },
          { pieces: [{ text: "One more look." }, { call: "task", args: { pieces: [{ brief: "Look at the ledge again, as if for the first time.", fork: true, name: "again" }] }, id: "t-1" }] },
          { pieces: [{ text: "It is too far." }] },
          { pieces: [{ text: "Settled." }] },
          { pieces: [{ text: "Settled." }] },
        ],
      },
    }));
    await (await s.play("She eyes the far ledge.")).done;
    const requests = s.models["lead-model"]!.requests;
    const told = requests.at(-1)!.messages.filter((message) => message.role === "toolResult").map((message) => textOf(message));
    const forks = s.trace.of("agent_started").filter((record) => record.event.kind === "agent_started" && record.event.operation === "task").length;
    await s.close();
    open = undefined;
    return { requests, told, forks };
  };
  // The fork's first request, as its runner counted it: the third the model was sent.
  const first = await run();
  expect(first.forks).toBe(1);
  const size = promptTokens(first.requests[2]!.messages as Message[], 3.2, 1372);
  const past = await run(64_000 - size + 1);
  expect(past.forks).toBe(0);
  expect(past.told.join("\n")).toContain(`${size} tokens`);
  const at = await run(64_000 - size);
  expect(at.forks).toBe(1);
});
