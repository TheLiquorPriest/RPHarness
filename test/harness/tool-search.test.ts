// Tool search, held by the harness (§6.8): RPH's own lead finds a host's tool its definition does
// not list, calls it through `tool_use`, and the call is treated as the found tool's own: the
// player's permission for its lane is asked, a rule on its result fires for it, and the trace shows
// it under its own name, never `tool_use`'s. Finding and using tools adds nothing to the tool list,
// which is the same in every request of the session. A family the definition keeps out of reach
// (`out_of_reach:`) is neither found nor called, and the user's setting caps what a search gives.
// Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ApprovalAsk, ApprovalsPort, JsonValue, RunScope } from "../../src/contract";
import { SHIPPED_GUIDANCE } from "../../src/helpers";
import { LEAD_FILE } from "../lead-file";
import { CHAT, type RecordedRequest, request, said, type Stage, stage, textOf, USER, WatchedSink } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const RULE = "---\ndescription: Fixture - fog on the rock.\nagents: [lead]\ncondition: fog\nscope: [result:weather_set]\n---\nFixture rule: say who sees the fog come in.\n";

/** The answer a call got, as the model read it in a later request. */
function answerTo(s: Stage, callId: string): string {
  for (const req of s.model.requests) {
    const found = req.messages.find((message) => message.role === "toolResult" && message.toolCallId === callId);
    if (found !== undefined) return textOf(found);
  }
  return "";
}

test("a host's tool the lead does not list is found, called through tool_use as itself, and the tool list holds still through the session", async () => {
  const ran: JsonValue[] = [];
  const asked: string[] = [];
  const approvals: ApprovalsPort = {
    permission: async (_scope, lane) => (lane === "world" ? "confirm" : "auto"),
    asked: async (_scope, ask) => {
      asked.push(`${ask.tool}:${ask.lane}`);
      return { go: true };
    },
    settled: async () => undefined,
  };
  const s = (open = await stage({
    files: { ".rules/fixture-fog.md": RULE },
    approvals,
    tools: {
      weather_set: {
        tier: "write",
        lane: "world",
        family: "weather",
        description: "Fixture: sets the weather over a region.",
        parameters: { properties: { region: { type: "string" }, state: { type: "string" } }, required: ["region", "state"] },
        run: async (args) => {
          ran.push(args);
          return said(`Weather set: ${JSON.stringify(args)}`);
        },
      },
    },
    answers: [
      { pieces: [{ call: "tool_search", args: { words: "weather" }, id: "search-1" }] },
      { pieces: [{ call: "tool_use", args: { name: "weather_set", args: { region: "Gannet Rock", state: "fog" } }, id: "use-1" }] },
      { pieces: [{ text: "<reply>Fog closes over the rock.</reply>" }] },
      // The next turn of the same session.
      { pieces: [{ call: "tool_use", args: { name: "weather_set", args: { region: "Gannet Rock", state: "gale" } }, id: "use-2" }] },
      { pieces: [{ text: "<reply>The gale comes on.</reply>" }] },
    ],
  }));

  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "lead" }))).outcome.status).toBe("released");

  expect(answerTo(s, "search-1")).toContain("weather_set");
  expect(ran).toEqual([
    { region: "Gannet Rock", state: "fog" },
    { region: "Gannet Rock", state: "gale" },
  ]);
  // Gated as itself: the player was asked about the found tool, on its own lane.
  expect(asked).toEqual(["weather_set:world", "weather_set:world"]);
  // Ruled on as itself: the rule on its result fired for it, and its text came back with the answer.
  expect(s.trace.of("rule_fired").map((record) => [record.event.firing.rule, record.event.firing.tool, record.event.firing.callId])).toEqual([["fixture-fog", "weather_set", "use-1"]]);
  expect(answerTo(s, "use-1")).toContain("Fixture rule: say who sees the fog come in.");
  // Traced as itself, once, and the carrier not at all.
  const started = s.trace.of("tool_started").filter((record) => record.event.callId.startsWith("use-"));
  expect(started.map((record) => [record.event.tool, record.event.callId, record.event.via])).toEqual([
    ["weather_set", "use-1", "tool_use"],
    ["weather_set", "use-2", "tool_use"],
  ]);
  const ended = s.trace.of("tool_ended").filter((record) => record.event.callId.startsWith("use-"));
  expect(ended.map((record) => [record.event.tool, record.event.callId, record.event.clean])).toEqual([
    ["weather_set", "use-1", false],
    ["weather_set", "use-2", true],
  ]);
  // The tool list is the same, byte for byte, in every request of the session, and the found tool is never in it.
  const lists = s.model.requests.map((req) => JSON.stringify(req.tools));
  expect(lists).toHaveLength(5);
  expect(new Set(lists).size).toBe(1);
  expect(s.model.requests[0]!.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["tool_search", "tool_use"]));
  expect(s.model.requests[0]!.tools.map((tool) => tool.name)).not.toContain("weather_set");
});

/** A model that takes tools added mid-conversation, in place (`toolChangesOf`: additions): one a search's finds are loaded on. */
const LOADS = { api: "openai-completions" as const, compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolAdditions: true } };

/** A host's tool that sets the weather, each call's arguments kept in `ran`. */
function weatherSet(ran: JsonValue[]) {
  return {
    tier: "read" as const,
    family: "weather",
    description: "Fixture: sets the weather over a region.",
    parameters: { properties: { region: { type: "string" }, state: { type: "string" } }, required: ["region", "state"] },
    run: async (args: JsonValue) => {
      ran.push(args);
      return said(`Weather set: ${JSON.stringify(args)}`);
    },
  };
}

/** The names the system messages after a request's opening add, in order. */
function added(req: RecordedRequest): string[] {
  return req.messages.slice(1).flatMap((message) => (message.role === "system" ? (message.toolsAdded ?? []).map((tool) => tool.name) : []));
}

test("on a model that loads them, a search's finds are loaded: declared once, after its answer, called by their own names as the lead's own from then on, and the opening holds; the next turn's work, begun afresh, holds them no longer", async () => {
  const ran: JsonValue[] = [];
  const s = (open = await stage({
    speaks: LOADS,
    tools: { weather_set: weatherSet(ran) },
    answers: [
      { pieces: [{ call: "tool_search", args: { words: "weather" }, id: "search-1" }] },
      { pieces: [{ call: "weather_set", args: { region: "Gannet Rock", state: "fog" }, id: "own-1" }] },
      { pieces: [{ call: "weather_set", args: { region: "Gannet Rock", state: "mist" }, id: "own-2" }] },
      { pieces: [{ text: "<reply>Fog closes over the rock.</reply>" }] },
      { pieces: [{ call: "weather_set", args: { region: "Gannet Rock", state: "gale" }, id: "own-3" }] },
      { pieces: [{ text: "<reply>The gale holds off.</reply>" }] },
    ],
  }));

  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "lead" }))).outcome.status).toBe("released");

  expect(answerTo(s, "search-1").split("\n").at(-1)).toBe("Loaded for you: weather_set. From your next call, call a loaded tool by its own name, as one of your own.");
  expect(ran).toEqual([
    { region: "Gannet Rock", state: "fog" },
    { region: "Gannet Rock", state: "mist" },
  ]);
  expect(answerTo(s, "own-1")).toBe('Weather set: {"region":"Gannet Rock","state":"fog"}');
  // Traced as the lead's own calls: no carrier.
  expect(s.trace.of("tool_started").filter((record) => record.event.callId === "own-1" || record.event.callId === "own-2").map((record) => [record.event.tool, record.event.via ?? null])).toEqual([
    ["weather_set", null],
    ["weather_set", null],
  ]);
  const requests = s.model.requests;
  // Declared once, in the system message right after the search's answer, and in every request of that work after it; not in the next turn's.
  expect(requests.map(added)).toEqual([[], ["weather_set"], ["weather_set"], ["weather_set"], [], []]);
  const at = requests[1]!.messages.findIndex((message) => message.role === "toolResult" && message.toolCallId === "search-1");
  expect(requests[1]!.messages[at + 1]?.role).toBe("system");
  expect(answerTo(s, "own-3")).toBe("weather_set is not in your own list of tools, but it is within your reach: tool_search with its name loads it, and you then call it by that name.");
  // The opening, its tools included, is the same in every request; tool_search is described as it loads.
  expect(new Set(requests.map((req) => JSON.stringify(req.messages[0]))).size).toBe(1);
  const opening = requests[0]!.messages[0];
  const declared = opening?.role === "system" ? (opening.toolsAdded ?? []) : [];
  expect(declared.map((tool) => tool.name)).not.toContain("weather_set");
  expect(declared.find((tool) => tool.name === "tool_search")?.description).toStartWith("Finds the tools you can use beyond your own, by words in their names, families and descriptions, and loads each one it shows: from your next call it is a tool of your own, called by its own name. Each tool found");
});

/** The ledger's parameters as its host gives them: as first loaded, and two changes of them. */
const SHAPES: Record<"first" | "book" | "shelf", JsonValue> = {
  first: { type: "object", properties: { holder: { type: "string" } }, required: ["holder"] },
  book: { type: "object", properties: { holder: { type: "string" }, book: { type: "string" } }, required: ["holder", "book"] },
  shelf: { type: "object", properties: { holder: { type: "string" }, shelf: { type: "string" } }, required: ["holder", "shelf"] },
};

for (const [label, second] of [
  ["changed once, then left as it is", "book"],
  ["changed twice", "shelf"],
  ["changed, then changed back", "first"],
] as const) {
  test(`a job's loaded tool across two restarts, ${label}, a call waiting on the owner's word across each: it stays the keeper's own, declared as it stands, and runs on his yes`, async () => {
    const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [tool_search]\n---\nFixture keeper: you keep the books.\n";
    const told: ApprovalAsk[] = [];
    const waits: { call: string; from: number; resolve: () => void }[] = [];
    /** Settles once the question of `call` is told at `from` or after in the order of tellings: a question waiting at a restart is told again by the same id after it, so a count of tellings names no call. */
    const toldOf = (call: string, from = 0): Promise<void> => {
      if (told.slice(from).some((ask) => ask.callId === call)) return Promise.resolve();
      const { promise, resolve } = Promise.withResolvers<void>();
      waits.push({ call, from, resolve });
      return promise;
    };
    const approvals: ApprovalsPort = {
      permission: async (_scope, lane) => (lane === "engine" ? "confirm" : "auto"),
      asked: async (_scope, ask) => {
        told.push(ask);
        for (const wait of waits) if (told.slice(wait.from).some((one) => one.callId === wait.call)) wait.resolve();
        return undefined;
      },
      settled: async () => undefined,
    };
    const ran: JsonValue[] = [];
    const s = (open = await stage({
      durable: true,
      speaks: LOADS,
      approvals,
      files: { ".agents/keeper.md": KEEPER },
      tools: { ledger_open: { tier: "write", lane: "engine", family: "money", description: "Fixture: opens a ledger for a holder.", parameters: { properties: { holder: { type: "string" } }, required: ["holder"] }, run: async (args) => (ran.push(args), said("Ledger opened.")) } },
      answers: [
        { pieces: [{ call: "tool_search", args: { words: "ledger" }, id: "search-1" }] },
        { pieces: [{ call: "ledger_open", args: { holder: "Mira" }, id: "own-1" }] },
        { pieces: [{ call: "ledger_open", args: { holder: "Mira", book: "blue" }, id: "own-2" }] },
        // own-2 still fits a tool left as it is, or changed back (an argument more is taken): only where it does not is there an own-3.
        ...(second === "shelf" ? [{ pieces: [{ call: "ledger_open", args: { holder: "Mira", shelf: "top" }, id: "own-3" }] }] : []),
        { pieces: [{ text: "Fixture: the ledger is open." }] },
      ],
    }));
    /** The host's manifests, its own and each session's, give the tool `shape`. */
    const setTo = async (shape: keyof typeof SHAPES): Promise<void> => {
      for (const file of ["host/tools.json", ...(await Array.fromAsync(new Bun.Glob("host/chats/*/sessions/*/tools.json").scan({ cwd: s.dir })))]) {
        const listed = JSON.parse(await readFile(join(s.dir, file), "utf8")) as { tools: { name: string; parameters: JsonValue }[] };
        for (const one of listed.tools) if (one.name === "ledger_open") one.parameters = SHAPES[shape];
        await writeFile(join(s.dir, file), JSON.stringify(listed));
      }
    };
    /** Restarts the process once what the call waiting keeps of its question has landed, and takes the job up. */
    const restart = async () => {
      while ((await s.harness.jobs.list({ user: USER })).jobs[0]?.state !== "running") await s.clock.idle();
      await s.clock.idle();
      const harness = await s.restart(true);
      await harness.jobs.list({ user: USER });
      return harness;
    };
    await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Fixture: open the ledger." });
    await toldOf("own-1");
    await setTo("book");
    await restart();
    // own-1 does not fit the changed tool: its next call is own-2, which waits on the owner's word.
    await toldOf("own-2");
    await setTo(second);
    const since = told.length;
    const harness = await restart();
    // own-2 fits the tool as it stands now, and waits again, told again after the restart; or it does not, and own-3, which does, waits.
    await toldOf(second === "shelf" ? "own-3" : "own-2", since);
    await harness.approvals.answer(USER, told.at(-1)!.id, { go: true });
    while (!["done", "failed", "cancelled"].includes((await harness.jobs.list({ user: USER })).jobs[0]?.state ?? "")) await s.clock.idle();

    expect((await harness.jobs.list({ user: USER })).jobs[0]?.state).toBe("done");
    expect(ran).toEqual([second === "shelf" ? { holder: "Mira", shelf: "top" } : { holder: "Mira", book: "blue" }]);
    for (const id of ["own-1", "own-2", "own-3"]) expect(answerTo(s, id)).not.toContain("You hold no tool named");
    // Each request declares the tool as it stood then; the last declares it as it stands now, and nothing takes it away for good.
    const declared = (req: RecordedRequest) => {
      const tools = new Map<string, JsonValue>();
      for (const message of req.messages.slice(1)) {
        if (message.role !== "system") continue;
        for (const one of message.toolsRemoved ?? []) tools.delete(one.name);
        for (const one of message.toolsAdded ?? []) tools.set(one.name, one.parameters as unknown as JsonValue);
      }
      return tools.get("ledger_open");
    };
    expect(declared(s.model.requests.at(-1)!)).toEqual(SHAPES[second]);
    expect(new Set(s.model.requests.map((req) => JSON.stringify(req.messages[0]))).size).toBe(1);
  });
}

test("two searches in one answer that show the same tool: the first loads it, the second says it is loaded already, and it is declared once", async () => {
  const ran: JsonValue[] = [];
  const s = (open = await stage({
    speaks: LOADS,
    tools: { weather_set: weatherSet(ran) },
    answers: [{ pieces: [{ call: "tool_search", args: { words: "weather" }, id: "search-1" }, { call: "tool_search", args: { words: "weather" }, id: "search-2" }] }, { pieces: [{ text: "<reply>The glass is falling.</reply>" }] }],
  }));

  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");

  expect(answerTo(s, "search-1").split("\n")).toContain("Loaded for you: weather_set. From your next call, call a loaded tool by its own name, as one of your own.");
  expect(answerTo(s, "search-2").split("\n")).toContain("Loaded earlier and still yours: weather_set.");
  expect(s.model.requests.map(added)).toEqual([[], ["weather_set"]]);
});

test("a tool loaded in a thread before a restart is the agent's own after it, declared where it was loaded and nowhere else", async () => {
  const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [tool_search, tool_use]\n---\nFixture keeper: you keep the weather of the rock.\n";
  const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-weather" };
  const ran: JsonValue[] = [];
  const s = (open = await stage({
    durable: true,
    speaks: LOADS,
    files: { ".agents/keeper.md": KEEPER },
    tools: { weather_set: weatherSet(ran) },
    answers: [
      { pieces: [{ call: "tool_search", args: { words: "weather" }, id: "search-1" }] },
      { pieces: [{ text: "Fixture: the glass is falling." }] },
      { pieces: [{ call: "weather_set", args: { region: "Gannet Rock", state: "gale" }, id: "own-1" }] },
      { pieces: [{ text: "Fixture: the gale comes on." }] },
    ],
  }));

  await s.harness.talk!(THREAD, "keeper", "Fixture: what can you set?", new WatchedSink());
  const again = await s.restart(true);
  await again.talk!(THREAD, "keeper", "Fixture: set a gale.", new WatchedSink());

  expect(ran).toEqual([{ region: "Gannet Rock", state: "gale" }]);
  expect(answerTo(s, "own-1")).toBe('Weather set: {"region":"Gannet Rock","state":"gale"}');
  expect(s.model.requests.map(added)).toEqual([[], ["weather_set"], ["weather_set"], ["weather_set"]]);
  expect(new Set(s.model.requests.map((req) => JSON.stringify(req.messages[0]))).size).toBe(1);
});

test("a loaded tool its host changed before a restart is taken away and declared again as it stands now, after the work so far; the opening does not move", async () => {
  const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [tool_search, tool_use]\n---\nFixture keeper: you keep the weather of the rock.\n";
  const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-weather" };
  const ran: JsonValue[] = [];
  const s = (open = await stage({
    durable: true,
    speaks: LOADS,
    files: { ".agents/keeper.md": KEEPER },
    tools: { weather_set: weatherSet(ran) },
    answers: [
      { pieces: [{ call: "tool_search", args: { words: "weather" }, id: "search-1" }] },
      { pieces: [{ text: "Fixture: the glass is falling." }] },
      { pieces: [{ call: "weather_set", args: { region: "Gannet Rock", state: "gale", hour: 6 }, id: "own-1" }] },
      { pieces: [{ text: "Fixture: the gale comes on." }] },
    ],
  }));

  await s.harness.talk!(THREAD, "keeper", "Fixture: what can you set?", new WatchedSink());
  // The host gives the tool a required argument more while the process is down: its manifests say so, the host's and each session's.
  for (const file of ["host/tools.json", ...(await Array.fromAsync(new Bun.Glob("host/chats/*/sessions/*/tools.json").scan({ cwd: s.dir })))]) {
    const listed = JSON.parse(await readFile(join(s.dir, file), "utf8")) as { tools: { name: string; parameters: JsonValue }[] };
    for (const one of listed.tools) if (one.name === "weather_set") one.parameters = { type: "object", properties: { region: { type: "string" }, state: { type: "string" }, hour: { type: "integer" } }, required: ["region", "state", "hour"] };
    await writeFile(join(s.dir, file), JSON.stringify(listed));
  }
  const again = await s.restart(true);
  await again.talk!(THREAD, "keeper", "Fixture: set a gale at six.", new WatchedSink());

  const changed = (req: RecordedRequest) => req.messages.slice(1).flatMap((message) => (message.role === "system" ? [...(message.toolsRemoved ?? []).map((one) => `-${one.name}`), ...(message.toolsAdded ?? []).map((one) => `+${one.name} ${JSON.stringify(one.parameters)}`)] : []));
  const before = JSON.stringify({ type: "object", properties: { region: { type: "string" }, state: { type: "string" } }, required: ["region", "state"] });
  const now = JSON.stringify({ type: "object", properties: { region: { type: "string" }, state: { type: "string" }, hour: { type: "integer" } }, required: ["region", "state", "hour"] });
  const third = s.model.requests[2]!;
  expect(changed(third)).toEqual([`+weather_set ${before}`, "-weather_set", `+weather_set ${now}`]);
  // Declared again after the work so far: the last message of the request.
  expect(third.messages.at(-1)?.role).toBe("system");
  expect(new Set(s.model.requests.map((req) => JSON.stringify(req.messages[0]))).size).toBe(1);
  expect(ran).toEqual([{ region: "Gannet Rock", state: "gale", hour: 6 }]);
});

test("a job's loaded tool whose call waits on the owner's word, its host given it a required argument while the process was down: after the restart its call is answered as not fitting, and the next request takes the tool away and declares it as it stands now, the opening as it was", async () => {
  const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [tool_search]\n---\nFixture keeper: you keep the books.\n";
  const told: ApprovalAsk[] = [];
  const asked = Promise.withResolvers<void>();
  const approvals: ApprovalsPort = {
    permission: async (_scope, lane) => (lane === "engine" ? "confirm" : "auto"),
    asked: async (_scope, ask) => {
      told.push(ask);
      asked.resolve();
      return undefined;
    },
    settled: async () => undefined,
  };
  const ran: JsonValue[] = [];
  const s = (open = await stage({
    durable: true,
    speaks: LOADS,
    approvals,
    files: { ".agents/keeper.md": KEEPER },
    tools: { ledger_open: { tier: "write", lane: "engine", family: "money", description: "Fixture: opens a ledger for a holder.", parameters: { properties: { holder: { type: "string" } }, required: ["holder"] }, run: async (args) => (ran.push(args), said("Ledger opened.")) } },
    answers: [{ pieces: [{ call: "tool_search", args: { words: "ledger" }, id: "search-1" }] }, { pieces: [{ call: "ledger_open", args: { holder: "Mira" }, id: "own-1" }] }, { pieces: [{ text: "Fixture: the ledger is not open." }] }],
  }));
  await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Fixture: open the ledger." });
  await asked.promise;
  // What the call keeps of its question is written as it goes: its job is listed as running once it has landed.
  while ((await s.harness.jobs.list({ user: USER })).jobs[0]?.state !== "running") await s.clock.idle();
  const before = s.model.requests.length;
  // The host gives the tool a required argument more while the process is down: its manifests say so, the host's and each session's.
  const now = { type: "object", properties: { holder: { type: "string" }, book: { type: "string" } }, required: ["holder", "book"] };
  for (const file of ["host/tools.json", ...(await Array.fromAsync(new Bun.Glob("host/chats/*/sessions/*/tools.json").scan({ cwd: s.dir })))]) {
    const listed = JSON.parse(await readFile(join(s.dir, file), "utf8")) as { tools: { name: string; parameters: JsonValue }[] };
    for (const one of listed.tools) if (one.name === "ledger_open") one.parameters = now;
    await writeFile(join(s.dir, file), JSON.stringify(listed));
  }
  const harness = await s.restart(true);
  await harness.jobs.list({ user: USER });
  const after = await s.model.received(before + 1);

  const changed = after.messages.slice(1).flatMap((message) => (message.role === "system" ? [...(message.toolsRemoved ?? []).map((one) => `-${one.name}`), ...(message.toolsAdded ?? []).map((one) => `+${one.name} ${JSON.stringify(one.parameters)}`)] : []));
  expect(changed.slice(-2)).toEqual(["-ledger_open", `+ledger_open ${JSON.stringify(now)}`]);
  expect(after.messages.at(-1)?.role).toBe("system");
  expect(JSON.stringify(after.messages[0])).toBe(JSON.stringify(s.model.requests[0]!.messages[0]));
  expect(answerTo(s, "own-1")).toStartWith("ledger_open was not run: the arguments you sent do not fit");
  expect(ran).toEqual([]);
});

test("a family the lead's definition keeps out of reach is neither found nor called, and the setting caps how many tools a search gives", async () => {
  const shipped = LEAD_FILE;
  const lead = shipped.replace(/^tools: .*$/m, (line) => `${line}\nout_of_reach: [weather]`);
  expect(lead).toContain("out_of_reach: [weather]");
  const ran: string[] = [];
  const tool = (name: string, family: string, description: string) => ({ tier: "read" as const, family, description, run: async () => (ran.push(name), said(`${name} ran`)) });
  const s = (open = await stage({
    config: "tools:\n  search: 1\n",
    files: { ".agents/lead.md": lead },
    tools: { weather_set: tool("weather_set", "weather", "Fixture: sets the tide-driven weather."), tide_read: tool("tide_read", "tides", "Fixture: reads the tide table."), tide_mark: tool("tide_mark", "tides", "Fixture: marks a tide on the chart.") },
    answers: [
      { pieces: [{ call: "tool_search", args: { words: "weather" }, id: "search-1" }, { call: "tool_search", args: { words: "tide" }, id: "search-2" }, { call: "tool_use", args: { name: "weather_set", args: {} }, id: "use-1" }] },
      { pieces: [{ text: "<reply>The tide turns.</reply>" }] },
    ],
  }));

  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");

  expect(answerTo(s, "search-1")).not.toContain("weather_set");
  const tides = ["tide_read", "tide_mark"].filter((name) => answerTo(s, "search-2").includes(name));
  expect(tides).toHaveLength(1);
  expect(answerTo(s, "use-1")).not.toBe("");
  expect(ran).toEqual([]);
});

const GM = "---\nname: gm\ndescription: Fixture game master.\nmodel: default\ntools: [file_write, tool_search, tool_use]\nout_of_reach: [reply]\n---\nFixture game master: set the scene for the lead.\n";
const LEAD = "---\nname: lead\ndescription: Fixture lead that hands work to a game master.\nmodel: default\ntools: [delegate, write_reply, reply_release]\ngiven:\n  - prompt:*\n  - briefing\n---\nFixture lead: answer the player.\n";

test("the reply tools are out of reach of a sub-agent whose definition keeps the reply family out: holding tool_search and tool_use it neither finds nor calls them, and the lead's reply is the one the player gets", async () => {
  const s = (open = await stage({
    files: { ".agents/gm.md": GM, ".agents/lead.md": LEAD },
    answers: [
      { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Set the scene at the landing." } }] },
      { pieces: [{ call: "file_write", args: { path: "sessions/s1/turns/t1/scratch/gm.md", op: "write", text: "The game master's own words.\n" } }] },
      { pieces: [{ call: "tool_search", args: { words: "reply release write" }, id: "search-1" }, { call: "tool_use", args: { name: "reply_release", args: { path: "sessions/s1/turns/t1/scratch/gm.md" } }, id: "use-1" }, { call: "tool_use", args: { name: "write_reply", args: { brief: "Say it.", live: true } }, id: "use-2" }] },
      { pieces: [{ text: "The landing is set." }] },
      { pieces: [{ text: "<reply>Gulls wheel over the landing.</reply>" }] },
    ],
  }));

  const { outcome, sink } = await s.turn(request("t1", { lead: "lead" }));

  expect(outcome).toMatchObject({ status: "released", reply: "Gulls wheel over the landing.", form: "tags" });
  expect(sink.text).toBe("Gulls wheel over the landing.");
  expect(s.trace.of("released").map((record) => record.agent?.definition)).toEqual(["lead"]);
  for (const name of ["reply_release", "write_reply"]) expect(answerTo(s, "search-1")).not.toContain(name);
  expect(answerTo(s, "use-1")).toBe("There is no tool named reply_release that you can use.");
  expect(answerTo(s, "use-2")).toBe("There is no tool named write_reply that you can use.");
});
test("the tool list holds through a session while its tools' files stand; with openingChangedShare at 0, a tool's file changed between turns has the opening made afresh and the tool declared again at the next turn", async () => {
  const s = (open = await stage({ config: "sessions:\n  openingChangedShare: 0\n", answers: Array.from({ length: 4 }, () => ({ pieces: [{ text: "<reply>The tide turns.</reply>" }] })) }));
  const shipped = await Bun.file(join(SHIPPED_GUIDANCE, ".tools", "chat_read.md")).text();
  const edited = shipped.replace(/^Reads messages of the chat.*$/m, "Fixture: reads the chat, edited mid-session.");
  expect(edited).not.toBe(shipped);
  const described = (index: number): string | undefined => s.model.requests[index]!.tools.find((tool) => tool.name === "chat_read")?.description;
  const tools = (index: number): string => JSON.stringify(s.model.requests[index]!.tools);
  const opening = (index: number): string => textOf(s.model.requests[index]!.messages[0]!);

  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "lead", parent: "t1" }))).outcome.status).toBe("released");
  await Bun.write(join(s.dir, "files", ".tools", "chat_read.md"), edited);
  expect((await s.turn(request("t3", { lead: "lead", parent: "t2" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t4", { lead: "lead", parent: "t3" }))).outcome.status).toBe("released");

  // Nothing changed between the first two turns: the declared tools and the opening block hold, byte for byte.
  expect(tools(1)).toBe(tools(0));
  expect(opening(1)).toBe(opening(0));
  expect(described(1)).not.toContain("edited mid-session");
  // The tool's file changed: the next turn declares it as it reads now, and its briefing names the file.
  expect(described(2)).toBe("Fixture: reads the chat, edited mid-session.");
  expect(textOf(s.model.requests[2]!.messages.at(-1)!)).toContain("Changed: @global/.tools/chat_read.md.");
  // Nothing changed since: the tools as declared again hold.
  expect(tools(3)).toBe(tools(2));
  expect(opening(3)).toBe(opening(2));
  expect(textOf(s.model.requests[3]!.messages.at(-1)!)).not.toContain("Changed:");
});

/** The answer each call of the lead's first message got, where it called by name a tool within its reach (`tide_read`), one out of it (`weather_set`), and a name no tool answers to. */
async function calledByName(speaks?: typeof LOADS): Promise<{ reached: string; outOfReach: string; none: string; ran: string[] }> {
  const lead = LEAD_FILE.replace(/^tools: .*$/m, (line) => `${line}\nout_of_reach: [weather]`);
  const ran: string[] = [];
  const tool = (name: string, family: string, description: string) => ({ tier: "read" as const, family, description, run: async () => (ran.push(name), said(`${name} ran`)) });
  const s = (open = await stage({
    ...(speaks !== undefined ? { speaks } : {}),
    files: { ".agents/lead.md": lead },
    tools: { weather_set: tool("weather_set", "weather", "Fixture: sets the weather."), tide_read: tool("tide_read", "tides", "Fixture: reads the tide table.") },
    answers: [
      { pieces: [{ call: "tide_read", args: {}, id: "t-1" }, { call: "weather_set", args: {}, id: "w-1" }, { call: "kelp_count", args: {}, id: "k-1" }] },
      { pieces: [{ text: "<reply>The tide turns.</reply>" }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  return { reached: answerTo(s, "t-1"), outOfReach: answerTo(s, "w-1"), none: answerTo(s, "k-1"), ran };
}

test("a tool called by name that is not in the agent's own list but within its reach is answered so: tool_use calls it by that name, tool_search says what it takes", async () => {
  const { reached, ran } = await calledByName();
  expect(reached).toBe("tide_read is not in your own list of tools, but it is within your reach: call it through tool_use by that name, and tool_search tells you what it takes.");
  expect(ran).toEqual([]);
});

test("on a model that loads found tools, a tool called by name within the agent's reach is answered so: tool_search with its name loads it", async () => {
  const { reached, ran } = await calledByName(LOADS);
  expect(reached).toBe("tide_read is not in your own list of tools, but it is within your reach: tool_search with its name loads it, and you then call it by that name.");
  expect(ran).toEqual([]);
});

test("a tool called by name whose family the agent's definition keeps out of its reach is answered as one it does not hold", async () => {
  expect((await calledByName()).outOfReach).toBe("You hold no tool named weather_set.");
});

test("a name no tool answers to is answered as a tool the agent does not hold", async () => {
  expect((await calledByName()).none).toBe("You hold no tool named kelp_count.");
});
