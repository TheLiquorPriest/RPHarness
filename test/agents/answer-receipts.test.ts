// A long answer of `delegate` or `agent_message` (build 2 of 1.2.2, task 2.14): past
// `tools.answerReceiptTokens` it is kept whole in the turn's `cache/answers/<call>.md`, and the
// caller is given its `answered` line, a receipt and the answer's start; a short one, and every one
// where the setting is `~`, whole. Any receipt, a `task` piece's too, is cut only where the caller
// can read the file: an agent with no file tool is given the whole, and the file is kept all the same.
// Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Stage } from "./support";
import { definition, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const GM = definition("gm", { model: "gm-model", tools: [] }, "Fixture GM: rule on what you are asked.");
const LONG = `The tide tables were read end to end.\n${Array.from({ length: 30 }, (_, at) => `Line ${at + 1} of the tide tables.`).join("\n")}`;
const SCOPE = { user: "reader", chat: "lighthouse", session: "s1", turn: "t1" };

/** What a call of the lead was answered, and the file its result names. */
function answered(s: Stage, callId: string): { text: string; kept: string | undefined } {
  const ended = s.trace.of("tool_ended").find((record) => record.event.callId === callId);
  if (ended === undefined) throw new Error(`The call ${callId} never ended.`);
  return { text: textOf(ended.event.result), kept: ended.event.result.kept };
}

async function kept(s: Stage, path: string): Promise<string> {
  const read = await s.env.files.read(SCOPE, path);
  if (read.status !== "read") throw new Error(`The answer's file is not there: ${read.status}`);
  return read.text;
}

test("a long answer to delegate and to agent_message is kept whole in a file, and the caller is given a receipt naming its lines and the answer cut", async () => {
  const s = (open = await stage({
    files: {
      ".agents/lead.md": definition("lead", { model: "lead-model", tools: ["delegate", "agent_message", "file_read"] }, "Fixture lead: you run the turn."),
      ".agents/gm.md": GM,
      "config.yml": "tools:\n  answerReceiptTokens: 20\n",
    },
    models: {
      "lead-model": [
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Read the tide tables." }, id: "d-1" }] },
        { pieces: [{ call: "agent_message", args: { agent: "gm-1", message: "Read them again." }, id: "m-1" }] },
        { pieces: [{ text: "Read twice." }] },
      ],
      "gm-model": [{ pieces: [{ text: LONG }] }, { pieces: [{ text: LONG }] }],
    },
  }));

  await (await s.play("When is low water?")).done;

  for (const id of ["d-1", "m-1"]) {
    const { text, kept: file } = answered(s, id);
    expect(file).toMatch(new RegExp(`cache/answers/${id}\\.md$`));
    const escaped = file!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    expect(text).toMatch(new RegExp(`^gm-1 answered:\\n\\ngm-1 made 1 model calls, sent \\d+ tokens and wrote \\d+\\. Its whole answer is lines 1 to 31 of ${escaped}, \\d+ tokens in all\\. Only the first \\d+ tokens of it follow here; file_read gives the rest, from line (\\d+)\\.\\n\\nThe tide tables were read end to end\\.`));
    // The line it reads on from is the first line it was not shown.
    const next = Number(/from line (\d+)\./.exec(text)![1]);
    const shown = text.split("file_read gives the rest")[1]!.split("\n\n").slice(1).join("\n\n");
    expect(shown.split("\n")).toHaveLength(next - 1);
    expect(text).not.toContain("Line 30 of the tide tables.");
    expect(await kept(s, file!)).toBe(`${LONG}\n`);
  }
});

test("an answer under the setting is given whole, and with the setting at ~ every answer is, with no file", async () => {
  const lead = definition("lead", { model: "lead-model", tools: ["delegate", "file_read"] }, "Fixture lead: you run the turn.");
  const models = (answer: string) => ({
    "lead-model": [{ pieces: [{ call: "delegate", args: { agent: "gm", brief: "Read the tide tables." }, id: "d-1" }] }, { pieces: [{ text: "Read." }] }],
    "gm-model": [{ pieces: [{ text: answer }] }],
  });

  const short = (open = await stage({ files: { ".agents/lead.md": lead, ".agents/gm.md": GM, "config.yml": "tools:\n  answerReceiptTokens: 20\n" }, models: models("Low water at noon.") }));
  await (await short.play("When is low water?")).done;
  // Nothing is kept in an answer's file; the call's answer is kept as any tool's is.
  expect(answered(short, "d-1").text).toBe("gm-1 answered:\n\nLow water at noon.");
  expect(answered(short, "d-1").kept ?? "").not.toContain("cache/answers/");
  await short.close();

  const whole = (open = await stage({ files: { ".agents/lead.md": lead, ".agents/gm.md": GM, "config.yml": "tools:\n  answerReceiptTokens: ~\n" }, models: models(LONG) }));
  await (await whole.play("When is low water?")).done;
  expect(answered(whole, "d-1").text).toBe(`gm-1 answered:\n\n${LONG}`);
  expect(answered(whole, "d-1").kept ?? "").not.toContain("cache/answers/");
});

test("a caller with no file tool is given a long answer whole, a task piece's too, and each file is kept for the record", async () => {
  const s = (open = await stage({
    files: {
      ".agents/lead.md": definition("lead", { model: "lead-model", tools: ["delegate", "task"] }, "Fixture lead: you run the turn."),
      ".agents/gm.md": GM,
      "config.yml": "tools:\n  answerReceiptTokens: 20\n  taskReceiptTokens: 20\n",
    },
    models: {
      "lead-model": [
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Read the tide tables." }, id: "d-1" }] },
        { pieces: [{ call: "task", args: { agent: "gm", pieces: [{ brief: "Read the tide tables again." }] }, id: "t-1" }] },
        { pieces: [{ text: "Read twice." }] },
      ],
      "gm-model": [{ pieces: [{ text: LONG }] }, { pieces: [{ text: LONG }] }],
    },
  }));

  await (await s.play("When is low water?")).done;

  const delegated = answered(s, "d-1");
  expect(delegated.text).toBe(`gm-1 answered:\n\n${LONG}`);
  expect(delegated.kept).toMatch(/cache\/answers\/d-1\.md$/);
  expect(await kept(s, delegated.kept!)).toBe(`${LONG}\n`);

  const tasked = answered(s, "t-1");
  expect(tasked.text).toContain("Line 30 of the tide tables.");
  expect(tasked.text).not.toContain("Its whole answer is lines");
  expect(tasked.kept).toMatch(/cache\/task\/t-1\.md$/);
});
