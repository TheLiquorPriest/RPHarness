// What a script hands out of itself and what it is handed (4.96): a value nested deeper than storage takes is refused in the
// script where it is handed over (to a tool, to the store, to a model call, printed or returned), in the
// shipped words, and the script goes on or ends by its own code; one at the bound goes through. The
// turn is answered either way. Every name and text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { SwitchesPort } from "../../src/contract";
import { request, said, type Stage, stage, textOf } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const ON: SwitchesPort = { state: async () => "on" };
const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [codemode, echo_tool]\ngiven: [prompt:*]\n---\nFixture lead: you run the turn.\n";
/** The most levels a value a script hands out may be nested (`MAX_VALUE_DEPTH`). */
const MOST = 790;
const REFUSED = `A value nested deeper than ${MOST} levels cannot be handed to a tool, kept or printed. Flatten it.`;

/** The text of a request's last message: what the agent was handed after its call. */
function lastResult(messages: readonly Message[] | undefined): string {
  const last = messages?.at(-1);
  return last?.role === "toolResult" ? last.content.map((part) => (part.type === "text" ? part.text : "")).join("") : "";
}

/** A script that builds a value `levels` deep (`levels` objects, one inside the other) and does `tail` with it. */
async function scripted(levels: number, tail: string): Promise<{ s: Stage; status: string; answer: string; echoed: number }> {
  let echoed = 0;
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD },
    switches: ON,
    tools: { echo_tool: { tier: "read", description: "Fixture: echoes.", run: async () => ((echoed += 1), said("echoed")) } },
    answers: [{ pieces: [{ call: "codemode", args: { code: `let a = 1; for (let i = 0; i < ${levels}; i++) a = { n: a };\n${tail}` }, id: "cm-1" }] }, { pieces: [{ text: "<reply>Fixture.</reply>" }] }],
  }));
  const { outcome } = await s.turn(request("t1", { lead: "lead" }));
  return { s, status: outcome.status, answer: lastResult(s.model.requests[1]?.messages), echoed };
}

const CAUGHT = (what: string) => `let said; try { ${what} said = "went"; } catch (error) { said = error.message; } text(said);`;

for (const [where, what] of [
  ["handed to a tool", "await tools.echo_tool(a);"],
  ["handed to code mode's own call", "await searchTools(a);"],
  ["kept", 'store("deep", a);'],
  ["printed", "text(a);"],
  ["printed to the console", "console.log(a);"],
] as const) {
  test(`a value nested deeper than the most, ${where}, is refused in the script in the shipped words, the script going on and the turn answered`, async () => {
    const { status, answer, echoed } = await scripted(MOST + 100, CAUGHT(what));
    expect(status).toBe("released");
    expect(answer).toMatch(new RegExp(`Output:\\n${REFUSED.replace(/[.]/g, "\\.")}$`));
    expect(echoed).toBe(0);
  }, 30_000);
}

test("a value nested deeper than the most, returned, ends the script in the shipped words, the turn answered", async () => {
  const { status, answer } = await scripted(MOST + 100, "return a;");
  expect(status).toBe("released");
  expect(answer).toContain(`What ended it:\nRangeError: ${REFUSED}`);
}, 30_000);

test("a value nested as deep as the most goes to a tool and into the store, and comes back from it", async () => {
  const { status, answer, echoed } = await scripted(MOST - 1, 'await tools.echo_tool(a); await searchTools(a).catch(() => 0); store("deep", a); let b = load("deep"); let n = 0; while (typeof b === "object") { b = b.n; n += 1; } text(n);');
  expect(status).toBe("released");
  expect(answer).toMatch(new RegExp(`Output:\\n${MOST - 1}$`));
  expect(echoed).toBe(1);
}, 30_000);

test("a tool that gives data and declares no shape for it answers a script's call in its words, as a tool that gives no data does; one that declares the shape gives the data", async () => {
  const run = async (tool: Record<string, unknown>): Promise<string> => {
    const s = (open = await stage({
      files: { ".agents/lead.md": LEAD },
      switches: ON,
      tools: { echo_tool: { tier: "read", description: "Fixture: echoes.", run: async () => ({ ...said("echoed"), data: { got: "ok" } }), ...tool } },
      answers: [{ pieces: [{ call: "codemode", args: { code: 'let said; try { said = JSON.stringify(await tools.echo_tool({})); } catch (error) { said = "threw " + error.message; } text(said);' }, id: "cm-1" }] }, { pieces: [{ text: "<reply>Fixture.</reply>" }] }],
    }));
    await s.turn(request("t1", { lead: "lead" }));
    const answer = lastResult(s.model.requests[1]?.messages);
    await s.close();
    open = undefined;
    return answer;
  };
  expect(await run({})).toMatch(/Output:\n"echoed"$/);
  expect(await run({ dataSchema: { type: "object", properties: { got: { type: "string" } } } })).toMatch(/Output:\n\{"got":"ok"\}$/);
}, 30_000);

test("the user's bounds of one kept value and of all that is kept each hold at their bound: a value as large as the bound is kept, one character more is refused in the shipped words", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD },
    switches: ON,
    config: "codemode:\n  storeValueChars: 12\n  storeChars: 20\n",
    tools: { echo_tool: { tier: "read", description: "Fixture: echoes.", run: async () => said("echoed") } },
    answers: [
      {
        pieces: [
          {
            call: "codemode",
            // "a" ten times is 12 characters of JSON; with its key "k", 13 of the store's 20; "b" five times and its key "j", 8 more: 21.
            args: { code: 'const tried = (what) => { try { what(); return "kept"; } catch (error) { return error.message; } };\ntext(tried(() => store("k", "a".repeat(11))));\ntext(tried(() => store("k", "a".repeat(10))));\ntext(tried(() => store("j", "b".repeat(4))));\ntext(tried(() => store("j", "b".repeat(5))));\ntext(JSON.stringify([load("k"), load("j")]));' },
            id: "cm-1",
          },
        ],
      },
      { pieces: [{ text: "<reply>Fixture.</reply>" }] },
    ],
  }));
  await s.turn(request("t1", { lead: "lead" }));
  const hint = "store() is for small things such as ids and sums. Show a picture with image(), keep large data in a variable, or write it to a file with a tool of yours.";
  expect(lastResult(s.model.requests[1]?.messages).split("Output:\n")[1]?.split("\n").filter((line) => !line.startsWith("==>"))).toEqual([
    `The value given to store("k") is 13 characters of JSON, and one value may be 12. ${hint}`,
    "kept",
    "kept",
    `The store is full: with this value it would pass 20 characters of JSON. store(key, undefined) removes a key. ${hint}`,
    '["aaaaaaaaaa","bbbb"]',
  ]);
}, 30_000);

test("the user's bound of the declarations an agent is told for its scripts holds at its bound, counted at the agent's ratio: a declaration as large as the bound is told, one token less names it in the line", async () => {
  const TABLE = { tide_table: { tier: "read" as const, description: "Fixture: the tide table.", dataSchema: { type: "object", properties: { high: { type: "string" }, low: { type: "string" } }, required: ["high", "low"] }, run: async () => ({ ...said("table"), data: { high: "nine", low: "three" } }) } };
  const LISTER = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [codemode, tide_table]\ngiven: [prompt:*]\n---\nFixture lead: you run the turn.\n";
  /** The opening the lead was sent, under `config`. */
  const opening = async (config: string): Promise<string> => {
    const s = (open = await stage({ files: { ".agents/lead.md": LISTER }, switches: ON, config, tools: TABLE, answers: [{ pieces: [{ text: "<reply>Fixture.</reply>" }] }] }));
    await s.turn(request("t1", { lead: "lead" }));
    const sent = (s.model.requests[0]?.messages ?? []).map((message) => textOf(message)).join("\n");
    await s.close();
    open = undefined;
    return sent;
  };
  const whole = await opening("tokens:\n  charsPerToken: 2\n");
  const declaration = /```ts\n(declare const tools: \{ tide_table[^\n]*)\n```/.exec(whole)?.[1] ?? "";
  expect(declaration).not.toBe("");
  const told = (sent: string) => sent.includes(declaration);
  const named = (sent: string) => sent.includes("These give data too and are not listed here: tide_table.");
  for (const ratio of [2, 4]) {
    const cost = Math.ceil(declaration.length / ratio);
    const at = await opening(`tokens:\n  charsPerToken: ${ratio}\ncodemode:\n  listedTokens: ${cost}\n`);
    expect([told(at), named(at)]).toEqual([true, false]);
    const below = await opening(`tokens:\n  charsPerToken: ${ratio}\ncodemode:\n  listedTokens: ${cost - 1}\n`);
    expect([told(below), named(below)]).toEqual([false, true]);
  }
}, 30_000);
