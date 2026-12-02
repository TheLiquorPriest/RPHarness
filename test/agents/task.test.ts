// `task` (series 1.2's plan, its section 7.3): one call starts every piece at once, each an instance
// of a profile, and answers once all have ended, a receipt for each with the lines of the file that
// holds its whole answer. An agent waiting for its pieces gives its place among the agents at once
// back, so agents that each start pieces never lock; a character's pieces play that character; a
// piece under a piece runs three deep, and a fourth level is answered with why; a definition's
// `starts:` says which profiles its agent may start. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { JsonObject } from "../../src/contract";
import type { Answer, Reply } from "../../src/testing/rig";
import { definition, gate, type Gate, type RecordedRequest, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

// It reads files, so a receipt may be cut to the file that keeps its piece's whole answer.
const LEAD = definition("lead", { model: "lead-model", tools: ["task", "delegate", "agent_message", "file_read"] }, "Fixture lead: you run the turn.");

/** The text of the message an agent starts from: the player's for the lead, the brief for a piece. */
function first(request: RecordedRequest): string {
  return textOf(request.messages[1] ?? { content: "" });
}

/** The answer to the last tool call a request carries. */
function lastResult(messages: readonly Message[]): string {
  const result = messages.filter((message) => message.role === "toolResult").at(-1);
  return result === undefined ? "" : textOf(result);
}

function call(name: string, args: JsonObject, id: string): Reply {
  return { pieces: [{ call: name, args, id }] };
}

function says(text: string): Reply {
  return { pieces: [{ text }] };
}

/** One script for every call of a model, each answered by what the call is. */
function routed(count: number, route: (request: RecordedRequest) => Reply | Promise<Reply>): Answer[] {
  return Array.from({ length: count }, () => route);
}

const SHORES = ["north shore", "south shore", "harbour", "lamp room"];
const LONG = (place: string) => `The ${place} was read end to end.\n${Array.from({ length: 30 }, (_, at) => `Line ${at + 1} of what was found at the ${place}.`).join("\n")}`;

test("a lead starts four pieces of its own definition in one call, all at once, and gets four receipts with the lines of the file that holds each whole answer", async () => {
  const arrived: string[] = [];
  const all = gate();
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, "config.yml": "tools:\n  taskReceiptTokens: 20\n" },
    models: {
      "lead-model": routed(6, async (request) => {
        const brief = first(request);
        const place = SHORES.find((one) => brief.includes(`Read the ${one}.`));
        if (place !== undefined) {
          arrived.push(place);
          if (arrived.length === SHORES.length) all.open();
          return { pieces: [{ hold: all }, { text: LONG(place) }] };
        }
        if (request.messages.some((message) => message.role === "toolResult")) return says("All four read.");
        return call("task", { pieces: SHORES.map((one) => ({ brief: `Read the ${one}.`, name: one })) }, "t-1");
      }),
    },
  }));

  const outcome = await (await s.play("Search the whole rock.")).done;

  expect(outcome).toMatchObject({ status: "done", text: "All four read." });
  // Every piece was asked of its model before any of them answered.
  expect([...arrived].sort()).toEqual([...SHORES].sort());
  const pieces = s.trace.of("agent_started").filter((record) => record.event.operation === "task");
  expect(pieces.map((record) => record.agent?.id).sort()).toEqual(["lead-1", "lead-2", "lead-3", "lead-4"]);
  expect(pieces.every((record) => record.agent?.definition === "lead" && record.parent?.call === "t-1")).toBe(true);

  const ended = s.trace.of("tool_ended").find((record) => record.event.callId === "t-1")!;
  const file = ended.event.result.kept!;
  expect(file).toMatch(/cache\/task\/t-1\.md$/);
  const answer = lastResult(s.models["lead-model"]!.requests.at(-1)!.messages);
  expect(answer).toStartWith("4 of 4 pieces were started; each came back as follows.");
  const read = await s.env.files.read({ user: "reader", chat: "lighthouse", session: "s1", turn: "t1" }, file);
  if (read.status !== "read") throw new Error(`The answers' file is not there: ${read.status}`);
  const lines = read.text.split("\n");
  const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const place of SHORES) {
    // Its receipt: what it used, the lines of the file, and its answer's start.
    const found = new RegExp(`(lead-\\d) \\(${place}\\) made 1 model calls, sent \\d+ tokens and wrote \\d+\\. Its whole answer is lines (\\d+) to (\\d+) of ${escaped}, \\d+ tokens; its first \\d+ follow\\.\\n\\n(lead-\\d) answered:\\n\\nThe ${place} was read end to end\\.(\\n\\n|$)`).exec(answer);
    expect(found).not.toBeNull();
    const [, handle, from, to, again] = found!;
    expect(again).toBe(handle);
    // The lines it names hold its whole answer, under its heading.
    expect(lines.slice(Number(from) - 1, Number(to)).join("\n")).toBe(`${handle} answered:\n\n${LONG(place)}`);
    expect(lines[Number(from) - 3]).toBe(`## ${handle} (${place})`);
  }
  // The receipts are cut; the file holds every line.
  expect(answer).not.toContain("Line 30 of what was found");
  expect(read.text).toContain("Line 30 of what was found at the lamp room.");
});

test("three agents that each start pieces do not lock at three places: each gives its place back while it waits, no more than three work at once, and all end", async () => {
  const leaves: Gate[] = [];
  const arrived: string[] = [];
  // How many leaves were held at their gates as each arrived, and who waits for the next one.
  const peaks: number[] = [];
  const waiters: (() => void)[] = [];
  const three = Promise.withResolvers<void>();
  const WORKER = definition("worker", { model: "worker-model", tools: ["task"] }, "Fixture worker.");
  const LEAF = definition("leaf", { model: "leaf-model", tools: [] }, "Fixture leaf.");
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/worker.md": WORKER, ".agents/leaf.md": LEAF, "config.yml": "limits:\n  turn:\n    agentsAtOnce: 3\n" },
    models: {
      "lead-model": routed(2, (request) => (request.messages.some((message) => message.role === "toolResult") ? says("Done.") : call("task", { agent: "worker", pieces: ["a", "b", "c"].map((part) => ({ brief: `Work part ${part}.` })) }, "t-lead"))),
      "worker-model": routed(6, (request) => {
        if (request.messages.some((message) => message.role === "toolResult")) return says("Worked.");
        const part = /Work part (\w)\./.exec(first(request))?.[1] ?? "?";
        return call("task", { agent: "leaf", pieces: [1, 2].map((n) => ({ brief: `Leaf ${part}${n}.` })) }, `t-${part}`);
      }),
      "leaf-model": routed(6, (request) => {
        const held = gate();
        leaves.push(held);
        arrived.push(/Leaf (\w\d)\./.exec(first(request))?.[1] ?? "?");
        const holding = leaves.filter((one) => !one.isOpen).length;
        peaks.push(holding);
        if (holding === 3) three.resolve();
        for (const waiter of waiters.splice(0)) waiter();
        return { pieces: [{ hold: held }, { text: "Leafed." }] };
      }),
    },
  }));
  const arrival = (): Promise<void> => {
    const next = Promise.withResolvers<void>();
    waiters.push(next.resolve);
    return next.promise;
  };

  const turn = await s.play("Split the work.");
  // Three leaves at work at once, each in a place a worker gave back while it waits for them.
  await three.promise;
  // Each gate opened frees a place: a leaf in line, or a worker its leaves have answered, takes it.
  while (leaves.some((held) => !held.isOpen)) {
    const next = Promise.race([arrival(), turn.done]);
    leaves.find((held) => !held.isOpen)!.open();
    if (arrived.length < 6) await next;
  }
  const outcome = await turn.done;

  expect(outcome).toMatchObject({ status: "done", text: "Done." });
  expect(arrived.sort()).toEqual(["a1", "a2", "b1", "b2", "c1", "c2"]);
  expect(Math.max(...peaks)).toBe(3);
  expect(s.trace.of("waiting").some((record) => record.event.for === "agent" && record.event.tool === "task")).toBe(true);
  expect(lastResult(s.models["lead-model"]!.requests.at(-1)!.messages)).toContain("3 of 3 pieces were started");
});

test("a character's pieces play that character, and a piece asked to play another is answered with why", async () => {
  const CHARACTER_FILE = definition("character", { model: "character-model", tools: ["task"] }, "Fixture character{{#plays}}: you are {{plays}}{{/plays}}.");
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/character.md": CHARACTER_FILE },
    models: {
      "lead-model": routed(2, (request) => (request.messages.some((message) => message.role === "toolResult") ? says("Heard Wren.") : call("delegate", { agent: "character", brief: "Think about the storm.", plays: "Wren" }, "d-1"))),
      "character-model": routed(3, (request) => {
        const brief = first(request);
        if (brief.includes("Remember the last storm.")) return says("The last storm took the jetty.");
        if (request.messages.some((message) => message.role === "toolResult")) return says(`I remember: ${lastResult(request.messages)}`);
        return call("task", { pieces: [{ brief: "Remember the last storm." }, { brief: "Remember as Gull.", plays: "Gull" }] }, "t-1");
      }),
    },
  }));

  const outcome = await (await s.play("Ask Wren about the storm.")).done;

  expect(outcome.status).toBe("done");
  const piece = s.trace.of("agent_started").find((record) => record.event.operation === "task")!;
  expect(piece.agent).toMatchObject({ definition: "character", plays: "Wren", parent: "character-1" });
  const asked = s.models["character-model"]!.requests.find((request) => first(request).includes("Remember the last storm."))!;
  expect(textOf(asked.messages[0]!)).toContain("you are Wren");
  expect(first(asked)).toContain("You play Wren.");
  const answer = s.trace.of("tool_ended").find((record) => record.event.callId === "t-1")!;
  expect(textOf(answer.event.result)).toContain("character was not started: you play Wren, so what you start plays Wren too, not Gull.");
  expect(s.trace.of("agent_started").filter((record) => record.event.operation === "task")).toHaveLength(1);
});

test("a piece under a piece runs three deep, and a fourth level is answered with why", async () => {
  const DEEP = definition("deep", { model: "deep-model", tools: ["task"] }, "Fixture deep.");
  const LEVELS = ["one", "two", "three", "four"];
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/deep.md": DEEP },
    models: {
      "lead-model": routed(2, (request) => (request.messages.some((message) => message.role === "toolResult") ? says("Deep enough.") : call("task", { agent: "deep", pieces: [{ brief: "Go to level one." }] }, "t-0"))),
      "deep-model": routed(6, (request) => {
        const level = LEVELS.findIndex((name) => first(request).includes(`Go to level ${name}.`));
        if (request.messages.some((message) => message.role === "toolResult")) return says(`Level ${LEVELS[level]} came back.`);
        return call("task", { pieces: [{ brief: `Go to level ${LEVELS[level + 1]}.` }] }, `t-${level + 1}`);
      }),
    },
  }));

  const outcome = await (await s.play("Go as deep as you may.")).done;

  expect(outcome.status).toBe("done");
  expect(s.trace.of("agent_started").filter((record) => record.event.operation === "task").map((record) => record.agent?.id)).toEqual(["deep-1", "deep-2", "deep-3"]);
  const refused = s.trace.of("tool_ended").find((record) => record.event.callId === "t-3")!;
  expect(textOf(refused.event.result)).toBe("deep was not started: it would stand 4 deep, and 3 is the most allowed.");
  expect(refused.event.result.error).toBe(true);
  expect(s.trace.of("limit").map((record) => record.event.hit)).toEqual([{ limit: "depth", per: "turn", max: 3, value: 4 }]);
});

test("a definition's starts says which profiles its agent may start: another is answered with why, by task and by delegate alike, and the rest start", async () => {
  const STARTS = "---\nname: lead\ndescription: Fixture lead.\nmodel: lead-model\ntools: [task, delegate]\nstarts: [leaf]\n---\nFixture lead: you run the turn.\n";
  const LEAF = definition("leaf", { model: "leaf-model", tools: [] }, "Fixture leaf.");
  const GM = definition("gm", { model: "gm-model", tools: [] }, "Fixture GM.");
  const s = (open = await stage({
    files: { ".agents/lead.md": STARTS, ".agents/leaf.md": LEAF, ".agents/gm.md": GM },
    models: {
      "lead-model": [
        { pieces: [{ call: "task", args: { pieces: [{ brief: "Count the stairs.", agent: "leaf" }, { brief: "Rule on the jump.", agent: "gm", name: "ruling" }] }, id: "t-1" }, { call: "delegate", args: { agent: "gm", brief: "Rule on the jump." }, id: "d-1" }] },
        says("Settled."),
      ],
      "leaf-model": [says("Ninety-nine stairs.")],
      "gm-model": [],
    },
  }));

  const outcome = await (await s.play("Climb.")).done;

  expect(outcome.status).toBe("done");
  const results = s.trace.of("tool_ended");
  const task = textOf(results.find((record) => record.event.callId === "t-1")!.event.result);
  expect(task).toContain("1 of 2 pieces were started");
  expect(task).toContain("ruling: gm was not started: you may start leaf.");
  expect(task).toContain("Ninety-nine stairs.");
  expect(textOf(results.find((record) => record.event.callId === "d-1")!.event.result)).toBe("gm was not started: you may start leaf.");
  expect(s.models["gm-model"]!.requests).toHaveLength(0);
});

test("pieces that work together share one notes file, named in each brief, with what every piece is told said once before each", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD },
    models: {
      "lead-model": routed(4, (request) => {
        if (first(request).includes("## Your task")) return says("Noted.");
        if (request.messages.some((message) => message.role === "toolResult")) return says("Both noted.");
        return call("task", { shared: "The storm reaches the rock tonight.", together: true, pieces: [{ brief: "Watch the sea." }, { brief: "Watch the sky." }] }, "t-1");
      }),
    },
  }));

  await (await s.play("Watch.")).done;

  const briefs = s.models["lead-model"]!.requests.map(first).filter((text) => text.includes("## Your task"));
  expect(briefs).toHaveLength(2);
  const notes = briefs.map((brief) => /keep their notes in (\S+)\. /.exec(brief)?.[1]);
  expect(notes[0]).toMatch(/scratch\/task-t-1-notes\.md$/);
  expect(notes[1]).toBe(notes[0]);
  for (const brief of briefs) expect(brief).toContain("## What every part of this work is told\n\nThe storm reaches the rock tonight.\n\n## Your task");
});

test("a caller whose host narrows its reach to its own folder shares no notes file and is named no file of the turn's: its pieces work each alone, and each receipt holds its piece's whole answer", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD },
    // Every agent's file tools reach its own folder alone at the chat's level, and it writes nowhere else.
    filesPort: (inner) => ({
      ...inner,
      places: async (scope, agent) => {
        const places = await inner.places(scope, agent);
        if (agent === undefined) return places;
        const mine = places.own !== undefined ? [places.own] : [];
        return { ...places, reads: mine, writable: mine };
      },
    }),
    models: {
      "lead-model": routed(4, (request) => {
        if (first(request).includes("## Your task")) return says("Noted.");
        if (request.messages.some((message) => message.role === "toolResult")) return says("Both noted.");
        return call("task", { shared: "The storm reaches the rock tonight.", together: true, pieces: [{ brief: "Watch the sea." }, { brief: "Watch the sky." }] }, "t-1");
      }),
    },
  }));

  await (await s.play("Watch.")).done;

  const briefs = s.models["lead-model"]!.requests.map(first).filter((text) => text.includes("## Your task"));
  expect(briefs).toHaveLength(2);
  for (const brief of briefs) expect(brief).not.toContain("keep their notes in");
  const answer = textOf(s.trace.of("tool_ended").find((record) => record.event.callId === "t-1")!.event.result);
  expect(answer).toContain("No notes file was shared");
  expect(answer).not.toContain("cache/task/");
  expect(answer.split("Noted.")).toHaveLength(3);
});

test("a fork asked to play someone, where its caller plays nobody, is answered with why and not started: a fork is its caller at work on a piece", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD },
    models: {
      "lead-model": routed(3, (request) => {
        if (first(request).includes("Read the harbour.")) return says("The harbour is empty.");
        if (request.messages.some((message) => message.role === "toolResult")) return says("Heard.");
        return call("task", { pieces: [{ brief: "Speak as Wren.", fork: true, plays: "Wren" }, { brief: "Read the harbour.", fork: true }] }, "t-1");
      }),
    },
  }));

  await (await s.play("Ask about the storm.")).done;

  const answer = textOf(s.trace.of("tool_ended").find((record) => record.event.callId === "t-1")!.event.result);
  expect(answer).toContain("1 of 2 pieces were started");
  expect(answer).toContain("lead was not started as a fork: a fork is you at work on a piece, and you play nobody, so it cannot play Wren. Leave fork out to start an agent that plays Wren.");
  // The one fork that was started plays nobody, as its caller.
  const forks = s.trace.of("agent_started").filter((record) => record.event.operation === "task");
  expect(forks).toHaveLength(1);
  expect(forks[0]?.agent?.plays).toBeUndefined();
});
