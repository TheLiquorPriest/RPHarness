// What a script hands out of itself and what it is handed (4.96): a value nested deeper than storage takes is refused in the
// script where it is handed over (to a tool, to the store, to a model call, printed or returned), in the
// shipped words, and the script goes on or ends by its own code; one at the bound goes through. The
// turn is answered either way. Every name and text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { SwitchesPort } from "../../src/contract";
import { request, said, type Stage, stage } from "../harness/support";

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
