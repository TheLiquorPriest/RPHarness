// Code mode (`codemode`, 4.96), in whole turns of the folder host on a scripted model: an agent that
// holds it where the owner has switched it on writes a script, Pi's sandbox runs it, and its agent's
// next request holds what the script printed, in the shipped words; its opening lists the
// declaration of each tool it holds that gives data. Where the switch is not on, nobody holds it.
// Every name and text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { SwitchesPort } from "../../src/contract";
import { scriptedClassifier } from "../../src/testing/rig/classifier";
import { CODEMODE_SWITCH } from "../../src/tools/codemode";
import { CHARACTER, CHAT, request, said, type Stage, stage, USER } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [codemode, tide_read, world_query]\ngiven: [prompt:*]\n---\nFixture lead: you run the turn.\n";

/** The host's registry, with code mode where `state` says. */
const switches = (state: "on" | "off" | "waiting"): SwitchesPort => ({ state: async (_user, thing) => (thing.kind === CODEMODE_SWITCH.kind && thing.name === CODEMODE_SWITCH.name && thing.target === CODEMODE_SWITCH.target ? state : "waiting") });

/** The text of a request's messages, the last one first: what the agent was handed after its call. */
const lastResult = (messages: readonly Message[]): string => {
  const last = messages.at(-1);
  return last?.role === "toolResult" ? last.content.map((part) => (part.type === "text" ? part.text : "")).join("") : "";
};

async function staged(state: "on" | "off" | "waiting" | undefined, code: string): Promise<Stage> {
  return (open = await stage({
    files: { ".agents/lead.md": LEAD },
    ...(state !== undefined ? { switches: switches(state) } : {}),
    tools: {
      tide_read: { tier: "read", description: "Fixture: the tide table.", dataSchema: { type: "object", properties: { high: { type: "string" } }, required: ["high"] }, run: async () => ({ ...said("high water at six"), data: { high: "six" } }) },
      world_query: { tier: "read", description: "Fixture: reads the world.", run: async () => said("the boat is late") },
    },
    answers: [{ pieces: [{ call: "codemode", args: { code }, id: "cm-1" }] }, { pieces: [{ text: "<reply>Fixture.</reply>" }] }],
  }));
}

test("a script of an agent that holds code mode where it is switched on runs, and its next request holds what it printed, in the shipped words", async () => {
  const s = await staged("on", 'text("the tide turns at six");');
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const [first, second] = s.model.requests;
  expect(first?.tools.map((tool) => tool.name)).toContain("codemode");
  // Its opening lists the tool that gives data by its declaration, and not the one that gives text.
  const opening = JSON.stringify(first?.messages.filter((message) => (message.role as string) === "system" || message.role === "user"));
  expect(opening).toContain("### `tide_read`");
  expect(opening).toContain("tide_read(args:");
  expect(opening).not.toContain("### `world_query`");
  expect(lastResult(second?.messages ?? [])).toMatch(/^The script finished after [\d.]+ seconds\.\nOutput:\nthe tide turns at six$/);
}, 30_000);

test("a script that throws is answered as a failure, in the shipped words", async () => {
  const s = await staged("on", 'throw new Error("no boat");');
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const ended = s.trace.of("tool_ended").find((record) => record.event.callId === "cm-1");
  expect(ended?.event.result.error).toBe(true);
  const answer = lastResult(s.model.requests[1]?.messages ?? []);
  expect(answer).toMatch(/^The script failed after [\d.]+ seconds\.\n/);
  expect(answer).toContain("What ended it:\nError: no boat");
  expect(answer).toContain("It had called no tool.");
}, 30_000);

for (const state of ["off", "waiting", undefined] as const) {
  test(`nobody holds code mode where its switch is ${state ?? "not given by the host"}`, async () => {
    const s = await staged(state, 'text("never");');
    await s.turn(request("t1", { lead: "lead" }));
    const [first, second] = s.model.requests;
    expect(first?.tools.map((tool) => tool.name)).not.toContain("codemode");
    expect(JSON.stringify(first?.messages)).not.toContain("### `tide_read`");
    expect(lastResult(second?.messages ?? [])).not.toContain("never");
  }, 30_000);
}

test("a switch turned off between two turns takes the tool and its index out of the agent's opening, told as switched off", async () => {
  let state: "on" | "off" = "on";
  const s = (open = await stage({
    // The lead is briefed, where a change of its opening is told.
    files: { ".agents/lead.md": LEAD.replace("given: [prompt:*]", "given: [briefing, prompt:*]") },
    switches: { state: async (user, thing) => (thing.kind === CODEMODE_SWITCH.kind ? state : switches("waiting").state(user, thing)) },
    tools: { tide_read: { tier: "read", description: "Fixture: the tide table.", dataSchema: { type: "object", properties: { high: { type: "string" } }, required: ["high"] }, run: async () => said("high water at six") }, world_query: { tier: "read", description: "Fixture: reads the world.", run: async () => said("the boat is late") } },
    answers: [{ pieces: [{ text: "<reply>Fixture one.</reply>" }] }, { pieces: [{ text: "<reply>Fixture two.</reply>" }] }],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  state = "off";
  expect((await s.turn(request("t2", { lead: "lead" }))).outcome.status).toBe("released");
  const [first, second] = s.model.requests;
  expect(first?.tools.map((tool) => tool.name)).toContain("codemode");
  expect(second?.tools.map((tool) => tool.name)).not.toContain("codemode");
  const told = JSON.stringify(second?.messages);
  expect(told).not.toContain("### `tide_read`");
  expect(told).toMatch(/Switched off: [^"]*\.tools\/codemode\.md[^"]*\.prompts\/codemode\.md|Switched off: [^"]*\.prompts\/codemode\.md[^"]*\.tools\/codemode\.md/);
}, 30_000);

const LEDGER = "The keeper's ledger: oil, wicks, and one crate of tinned peaches.\n";
const LOG = "The light log: lit at dusk, trimmed at midnight.\n";

test("a script's calls of the agent's own tools run through the steps of a call of its own, traced as the script's, and only what it printed reaches the model", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD.replace("tools: [codemode, tide_read, world_query]", "tools: [codemode, file_read, file_find]"), [`chats/${CHARACTER}/${CHAT}/persistent-workspace/ledger.md`]: LEDGER, [`chats/${CHARACTER}/${CHAT}/persistent-workspace/log.md`]: LOG },
    switches: switches("on"),
    answers: [
      {
        pieces: [
          {
            call: "codemode",
            args: { code: 'const a = await tools.file_read({ path: "persistent-workspace/ledger.md" });\nconst b = await tools.file_read({ path: "persistent-workspace/log.md" });\nconst found = await tools.file_find({ by: "glob", pattern: "*.md", path: "persistent-workspace" });\ntext(`read ${a.includes("peaches") && b.includes("midnight") ? "both" : "neither"}, found ${JSON.stringify(found).includes("ledger.md") ? "the ledger" : "nothing"}`);' },
            id: "cm-1",
          },
        ],
      },
      { pieces: [{ text: "<reply>Fixture.</reply>" }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const next = s.model.requests[1]?.messages ?? [];
  expect(lastResult(next)).toMatch(/Output:\nread both, found the ledger$/);
  // None of the three answers reached the model.
  expect(JSON.stringify(next)).not.toContain("tinned");
  expect(JSON.stringify(next)).not.toContain("trimmed");
  const started = s.trace.of("tool_started").filter((record) => record.event.via === "codemode");
  expect(started.map((record) => [record.event.tool, record.event.callId])).toEqual([
    ["file_read", "cm-1/c1"],
    ["file_read", "cm-1/c2"],
    ["file_find", "cm-1/c3"],
  ]);
  const ended = s.trace.of("tool_ended").filter((record) => record.event.callId.startsWith("cm-1/"));
  expect(ended.map((record) => [record.event.callId, record.event.result.error === true])).toEqual([
    ["cm-1/c1", false],
    ["cm-1/c2", false],
    ["cm-1/c3", false],
  ]);
}, 30_000);

test("under one tool call at once a script's calls each take the place and its codemode call takes none, and a tool only its model calls is not a script's", async () => {
  const s = (open = await stage({
    config: "limits:\n  toolsAtOnce: 1\n",
    files: { ".agents/lead.md": LEAD.replace("tools: [codemode, tide_read, world_query]", "tools: [codemode, file_read, tool_search, window]"), [`chats/${CHARACTER}/${CHAT}/persistent-workspace/ledger.md`]: LEDGER },
    switches: switches("on"),
    answers: [
      {
        pieces: [
          {
            call: "codemode",
            args: { code: 'const [a, b] = await Promise.all([tools.file_read({ path: "persistent-workspace/ledger.md" }), tools.file_read({ path: "persistent-workspace/ledger.md" })]);\ntext(`${a === b} ${JSON.stringify(ALL_TOOLS)}`);' },
            id: "cm-1",
          },
        ],
      },
      { pieces: [{ text: "<reply>Fixture.</reply>" }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const output = lastResult(s.model.requests[1]?.messages ?? []);
  // Both reads ran, one after the other, and the script lists only the tool it may call.
  expect(output).toMatch(/Output:\ntrue \[\{"name":"file_read",/);
  expect(output).not.toContain('"name":"tool_search"');
  expect(output).not.toContain('"name":"window"');
  expect(output).not.toContain('"name":"codemode"');
}, 30_000);

const CLASSIFIED = "rules:\n  classifier:\n    connection: fixture-classifier\n    model: scripted-classifier\n";

test("a script asks the classifier the user named for rules' questions through the model layer, lists no other model, and draws nothing where its agent may not", async () => {
  const classifier = scriptedClassifier([{ probability: 0.75, input: 30 }]);
  const s = (open = await stage({
    config: CLASSIFIED,
    classifier,
    files: { ".agents/lead.md": LEAD },
    switches: switches("on"),
    answers: [
      {
        pieces: [
          {
            call: "codemode",
            args: {
              code: [
                'const [classifier] = await models.getAvailableOfType("classifier");',
                'const images = await models.getAvailableOfType("image");',
                'const asked = await models.classify(classifier, { state: { line: "The boat came in." }, questions: { arrived: { type: "bool", instructions: "Did the boat arrive?", criteria: { true: "it did", false: "it did not" } } } });',
                "let drew;",
                'try { await models.generateImages({ provider: "nobody", id: "none" }, { input: [{ type: "text", text: "a boat" }] }); drew = "drew"; } catch (error) { drew = error.message; }',
                'text(`${classifier.provider}/${classifier.id} ${images.length} ${asked.stopReason} ${asked.answers.arrived.probability} | ${drew}`);',
              ].join("\n"),
            },
            id: "cm-1",
          },
        ],
      },
      { pieces: [{ text: "<reply>Fixture.</reply>" }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const output = lastResult(s.model.requests[1]?.messages ?? []);
  expect(output).toMatch(/Output:\nfixture-classifier\/scripted-classifier 0 stop 0.75 \| /);
  // The tools behind a script's model calls are never declared to the model.
  expect(s.model.requests[0]?.tools.map((tool) => tool.name).filter((name) => name.startsWith("pi.codemode."))).toEqual([]);
  expect(classifier.requests).toHaveLength(1);
  expect(classifier.requests[0]?.context.state).toEqual({ line: "The boat came in." });
  // The classifier's call is the agent's: counted in its usage.
  const ended = s.trace.of("tool_ended").find((record) => record.event.tool === "pi.codemode.models.classify");
  expect(ended?.event.callId).toMatch(/^cm-1\/c\d+$/);
  expect(ended?.event.result.error).not.toBe(true);
}, 30_000);

test("an agent that names code mode where the owner has not switched it on has its file's problem said, code mode is listed waiting once for each file that names it, and once he switches it on the page lists it and no problem stands", async () => {
  let state: "on" | "off" | "waiting" = "waiting";
  const s = (open = await stage({
    // A folder definition, whose `tools.yml` names its tools.
    files: { ".agents/keeper/agent.yml": 'description: "Fixture keeper."\n', ".agents/keeper/config.yml": 'connection: "default"\n', ".agents/keeper/tools.yml": 'tools:\n  codemode: "held"\n  file_read: "held"\n', ".agents/keeper/system-prompt.md": "Fixture keeper.\n" },
    switches: { state: async (user, thing) => (thing.kind === CODEMODE_SWITCH.kind ? state : switches("waiting").state(user, thing)) },
    answers: [],
  }));
  const scope = { user: USER, chat: CHAT, session: "s1" };
  const said = async () => (await s.harness.problems(scope)).filter((problem) => problem.message.includes("codemode"));
  const waiting = await said();
  expect(waiting).toHaveLength(1);
  expect(waiting[0]?.path).toContain(".agents/keeper/tools.yml");
  expect(waiting[0]?.message).toBe("`tools` names codemode, which runs scripts the agent writes, and it is not switched on yet. It is left out until the owner of the server switches it on.");
  expect((await s.harness.external.list(scope)).filter((entry) => entry.kind === "code-mode").map(({ kind, name, runs, state: stands }) => [kind, name, runs, stands])).toEqual([["code-mode", "codemode", "scripts", "waiting"]]);
  state = "off";
  expect((await said())[0]?.message).toBe("`tools` names codemode, which runs scripts the agent writes, and it is switched off. It is left out until the owner of the server switches it on.");
  state = "on";
  expect(await said()).toEqual([]);
  expect((await s.harness.external.list(scope)).filter((entry) => entry.kind === "code-mode").map((entry) => entry.state)).toEqual(["on"]);
}, 30_000);

test("a definition written as one file that names code mode where the owner has not switched it on is told so at its own file and line, and has its entry", async () => {
  let state: "on" | "off" | "waiting" = "waiting";
  const s = (open = await stage({
    files: { ".agents/scribe.md": "---\nname: scribe\ndescription: Fixture scribe.\nmodel: default\ntools:\n  - file_read\n  - codemode\n---\nFixture scribe.\n" },
    switches: { state: async (user, thing) => (thing.kind === CODEMODE_SWITCH.kind ? state : switches("waiting").state(user, thing)) },
    answers: [],
  }));
  const scope = { user: USER, chat: CHAT, session: "s1" };
  const said = async () => (await s.harness.problems(scope)).filter((problem) => problem.message.includes("codemode"));
  const waiting = await said();
  expect(waiting.map((problem) => [problem.path.endsWith(".agents/scribe.md"), problem.line, problem.message])).toEqual([[true, 7, "`tools` names codemode, which runs scripts the agent writes, and it is not switched on yet. It is left out until the owner of the server switches it on."]]);
  const listed = (await s.harness.external.list(scope)).filter((entry) => entry.kind === "code-mode");
  expect(listed.map(({ kind, name, runs, state: stands, path }) => [kind, name, runs, stands, path.endsWith(".agents/scribe.md")])).toEqual([["code-mode", "codemode", "scripts", "waiting", true]]);
  state = "off";
  expect((await said()).map((problem) => problem.message)).toEqual(["`tools` names codemode, which runs scripts the agent writes, and it is switched off. It is left out until the owner of the server switches it on."]);
  state = "on";
  expect(await said()).toEqual([]);
  expect((await s.harness.external.list(scope)).filter((entry) => entry.kind === "code-mode").map((entry) => entry.state)).toEqual(["on"]);
}, 30_000);

test("a model's own call whose id ends as a script's call's or a found tool's would is the model's: traced as its own, its answer in its next request", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD },
    switches: switches("on"),
    tools: { tide_read: { tier: "read", description: "Fixture: reads the tide.", run: async () => said("The tide is high.") } },
    answers: [{ pieces: [{ call: "tide_read", args: {}, id: "toolu-1/c1" }, { call: "tide_read", args: {}, id: "toolu-2/found" }] }, { pieces: [{ text: "<reply>Fixture.</reply>" }] }],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  for (const id of ["toolu-1/c1", "toolu-2/found"]) {
    const started = s.trace.of("tool_started").find((record) => record.event.callId === id);
    expect(started?.event.tool).toBe("tide_read");
    expect(started?.event.via).toBeUndefined();
    const answered = s.model.requests[1]?.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
    expect(answered?.role === "toolResult" ? answered.content : undefined).toEqual([{ type: "text", text: "The tide is high." }]);
  }
}, 30_000);
