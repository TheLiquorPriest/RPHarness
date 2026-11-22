// Purposes (series 1.2's plan, its section 6.3): a definition hands a start what it names for the
// purpose the start names (`for`), in place of its `given:`, less what the start leaves out
// (`leave`), with what the start attaches; a start that names no purpose, or one the definition
// does not have, is handed `given:`, and the second is told so. A preview starts nobody, takes no
// handle and leaves the host no list: it answers what a start would hand over, name by name with
// its size and who named it. The host is told the purpose with each list, and each start record
// carries it. A message that names a purpose gives what the definition names for it that the agent
// does not have. `job_start` takes the same, and a job keeps its purpose with its start. Everything
// here is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { JobView } from "../../src/contract";
import { tokensOf } from "../../src/model/tokens";
import type { Answer, Reply } from "../../src/testing/rig";
import { request, stage as harnessStage } from "../harness/support";
import { jobOf } from "../jobs/support";
import { definition, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** The views the host offers, by name: what each item is. */
const VIEWS: Record<string, string> = {
  "story:a": "Fixture view a: the tide is out and the causeway shows.",
  "story:b": "Fixture view b: the keeper's lamp is lit.",
  "story:c": "Fixture view c: a gull circles the rock twice.",
  "story:d": "Fixture view d: the boat is moored at the north steps.",
};

/** RPH's own estimate of an item's size, at the default characters to a token. */
const tokens = (name: string): number => tokensOf(VIEWS[name] ?? "", 3.2);

const LEAD = definition("lead", { model: "lead-model", tools: ["delegate", "agent_message"] }, "Fixture lead: you run the turn.");
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: gm-model\ntools: []\nreads: []\ngiven: [story:a, story:b, story:c]\npurposes: {take-in: [story:a, story:b]}\n---\nFixture GM: rule on what you are asked.\n";

/** The answer a call got, as the lead read it in its last request. */
function answerTo(s: Stage, callId: string): string {
  const requests = s.models["lead-model"]?.requests ?? [];
  const found = requests.at(-1)?.messages.find((message: Message) => message.role === "toolResult" && message.toolCallId === callId);
  return found === undefined ? "" : textOf(found);
}

/** Each sub-agent's start record, by its handle: what it was handed by name, and the purpose it was started for. */
function starts(s: Stage): { agent: string | undefined; given: string[]; for: string | undefined }[] {
  return s.trace
    .of("agent_started")
    .filter((record) => record.agent?.definition === "gm")
    .map((record) => ({ agent: record.agent?.id, given: record.event.given, for: record.event.for }));
}

test("a start is handed its definition's list for its purpose, less what it leaves out, with what it attaches; one for no purpose, or for one the definition lacks, is handed given", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/gm.md": GM },
    views: VIEWS,
    models: {
      "lead-model": [
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the crossing." }, id: "d-1" }] },
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Take in the rock.", for: "take-in" }, id: "d-2" }] },
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Take in the tide.", for: "take-in", leave: ["story:b"] }, id: "d-3" }] },
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Take in the steps.", for: "take-in", attach: ["story:d"] }, id: "d-4" }] },
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Take out the boat.", for: "take-out" }, id: "d-5" }] },
        { pieces: [{ text: "Settled." }] },
      ],
      "gm-model": [{ pieces: [{ text: "Ruled." }] }, { pieces: [{ text: "Taken in." }] }, { pieces: [{ text: "Taken in." }] }, { pieces: [{ text: "Taken in." }] }, { pieces: [{ text: "Taken out." }] }],
    },
  }));

  expect((await (await s.play("We cross at dawn.")).done).status).toBe("done");

  expect(starts(s)).toEqual([
    { agent: "gm-1", given: ["story:a", "story:b", "story:c"], for: undefined },
    { agent: "gm-2", given: ["story:a", "story:b"], for: "take-in" },
    { agent: "gm-3", given: ["story:a"], for: "take-in" },
    { agent: "gm-4", given: ["story:a", "story:b", "story:d"], for: "take-in" },
    { agent: "gm-5", given: ["story:a", "story:b", "story:c"], for: "take-out" },
  ]);
  // What a start was handed is in its brief, whole, and nothing it was not handed.
  const third = textOf(s.models["gm-model"]!.requests[2]!.messages[1] ?? { content: "" });
  expect(third).toContain(`### story:a\n\n${VIEWS["story:a"]}`);
  expect(third).not.toContain("story:b");
  // The host is told the purpose with each list, and keeps it with the list.
  expect(s.told.flatMap((told) => (told.kind === "attachments" ? [told.moment.purpose] : []))).toEqual([undefined, "take-in", "take-in", "take-in", "take-out"]);
  const kept = (await s.kept("events")).filter((line) => line["kind"] === "attachments");
  expect(kept.map((line) => line["purpose"])).toEqual([undefined, "take-in", "take-in", "take-in", "take-out"]);
  // A purpose the definition lacks is said after the answer, with the purposes it has.
  expect(answerTo(s, "d-5")).toBe("gm-5 answered:\n\nTaken out.gm-5 has no purpose take-out: its purposes are take-in. It was handed what its definition gives a start that names no purpose.");
  expect(answerTo(s, "d-2")).toBe("gm-2 answered:\n\nTaken in.");
});

test("a preview answers what a start would hand over, name by name with its size and who named it, and starts nobody, takes no handle and leaves the host no list", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/gm.md": GM },
    views: VIEWS,
    models: {
      "lead-model": [
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Take in the steps.", for: "take-in", leave: ["story:b"], attach: ["story:d", "story:z"], preview: true }, id: "p-1" }] },
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Take in the steps.", for: "take-in", attach: ["story:d"] }, id: "d-1" }] },
        { pieces: [{ text: "Settled." }] },
      ],
      "gm-model": [{ pieces: [{ text: "Taken in." }] }],
    },
  }));

  expect((await (await s.play("We cross at dawn.")).done).status).toBe("done");

  expect(answerTo(s, "p-1")).toBe(
    [
      `Nobody was started. gm, started for take-in, would be handed ${tokens("story:a") + tokens("story:d")} tokens of what it is given by name.`,
      `story:a: ${tokens("story:a")} tokens, named by its definition.`,
      `story:d: ${tokens("story:d")} tokens, added by you.`,
      "story:z: it could not be found, so it would not be handed over.",
      "story:b: its definition names it, and you leave it out.",
    ].join("\n"),
  );
  const preview = s.trace.of("tool_ended").find((record) => record.event.callId === "p-1");
  expect(preview?.event.result.details).toEqual({
    preview: true,
    agent: "gm",
    for: "take-in",
    items: [
      { ref: "story:a", from: "definition", tokens: tokens("story:a") },
      { ref: "story:d", from: "caller", tokens: tokens("story:d") },
      { ref: "story:z", from: "caller" },
    ],
    left: ["story:b"],
  });
  // The start after it takes the first handle: the preview took none, and started nobody.
  expect(starts(s)).toEqual([{ agent: "gm-1", given: ["story:a", "story:b", "story:d"], for: "take-in" }]);
  expect(s.models["gm-model"]!.requests).toHaveLength(1);
  // The host was asked for the preview's views, marked a preview, and keeps only the start's list.
  const asked = s.told.flatMap((told) => (told.kind === "attachments" ? [{ agent: told.agent.id, moment: told.moment }] : []));
  expect(asked).toEqual([
    { agent: "gm-1", moment: { task: "Take in the steps.", purpose: "take-in", preview: true } },
    { agent: "gm-1", moment: { task: "Take in the steps.", purpose: "take-in" } },
  ]);
  const kept = (await s.kept("events")).filter((line) => line["kind"] === "attachments");
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatchObject({ purpose: "take-in", agent: { id: "gm-1" } });
});

test("a definition without purposes hands given to every start, whatever it names, and a preview of it says so", async () => {
  const plain = definition("gm", { model: "gm-model", tools: [], given: ["story:a", "story:c"] }, "Fixture GM.");
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/gm.md": plain },
    views: VIEWS,
    models: {
      "lead-model": [
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the crossing.", preview: true }, id: "p-1" }] },
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the crossing.", for: "check", preview: true }, id: "p-2" }] },
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the crossing." }, id: "d-1" }] },
        { pieces: [{ text: "Settled." }] },
      ],
      "gm-model": [{ pieces: [{ text: "Ruled." }] }],
    },
  }));

  expect((await (await s.play("We cross at dawn.")).done).status).toBe("done");

  expect(starts(s)).toEqual([{ agent: "gm-1", given: ["story:a", "story:c"], for: undefined }]);
  const items = [`story:a: ${tokens("story:a")} tokens, named by its definition.`, `story:c: ${tokens("story:c")} tokens, named by its definition.`];
  expect(answerTo(s, "p-1")).toBe([`Nobody was started. gm would be handed ${tokens("story:a") + tokens("story:c")} tokens of what it is given by name.`, ...items].join("\n"));
  expect(answerTo(s, "p-2")).toBe(
    [`Nobody was started. gm, started for check, would be handed ${tokens("story:a") + tokens("story:c")} tokens of what it is given by name. It has no purpose check, so it would be handed what its definition gives a start that names no purpose.`, ...items].join("\n"),
  );
});

test("a message that names a purpose gives what the definition names for it that the agent does not have, marked new, and its stretch's start record names the purpose", async () => {
  const gm = "---\nname: gm\ndescription: Fixture GM.\nmodel: gm-model\ntools: []\nreads: []\ngiven: [story:a]\npurposes:\n  check:\n    - story:a\n    - story:c\n---\nFixture GM: rule on what you are asked.\n";
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/gm.md": gm },
    views: VIEWS,
    models: {
      "lead-model": [
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the crossing." }, id: "d-1" }] },
        { pieces: [{ call: "agent_message", args: { agent: "gm-1", message: "Now check the gull.", for: "check" }, id: "m-1" }] },
        { pieces: [{ text: "Settled." }] },
      ],
      "gm-model": [{ pieces: [{ text: "Ruled." }] }, { pieces: [{ text: "Checked." }] }],
    },
  }));

  expect((await (await s.play("We cross at dawn.")).done).status).toBe("done");

  const second = s.models["gm-model"]!.requests[1]!.messages;
  const message = textOf(second.at(-1) ?? { content: "" });
  // What it had is not given again; what it did not have comes with the message, marked new.
  expect(message).toContain(`### story:c (new)\n\n${VIEWS["story:c"]}`);
  expect(message).not.toContain("### story:a");
  expect(message).toContain("Now check the gull.");
  const records = s.trace.of("agent_started").filter((record) => record.agent?.id === "gm-1");
  expect(records.map((record) => [record.event.for, record.event.sent])).toEqual([
    [undefined, [{ name: "story:a", tokens: tokens("story:a"), from: "definition" }]],
    ["check", [{ name: "story:c", tokens: tokens("story:c"), from: "definition" }]],
  ]);
  const told = s.told.flatMap((item) => (item.kind === "attachments" ? [{ refs: item.refs.map((ref) => [ref.ref, ref.from]), purpose: item.moment.purpose }] : []));
  expect(told).toEqual([
    { refs: [["story:a", "definition"]], purpose: undefined },
    {
      refs: [
        ["story:a", "again"],
        ["story:c", "definition"],
      ],
      purpose: "check",
    },
  ]);
  expect(answerTo(s, "m-1")).toBe("gm-1 answered:\n\nChecked.");
});

test("job_start takes a purpose and what to leave out, keeps them with the job, says a purpose its definition lacks, and its preview starts no job", async () => {
  const lead = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [job_start]\ngiven:\n  - briefing\n---\nFixture lead: you run the turn.\n";
  const keeper = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: []\ngiven: [file:notes/a.md, file:notes/b.md, file:notes/c.md]\npurposes: {tally: [file:notes/a.md, file:notes/b.md]}\n---\nFixture keeper: you count what you are asked to count.\n";
  const notes = { a: "Fixture note a: seven bells hang in the tower.\n", b: "Fixture note b: two of them are cracked.\n", c: "Fixture note c: the rope is new.\n" };
  const tally = "Count the bells in the tower.";
  const count = "Count the lamps on the quay.";
  const call = (id: string, args: Record<string, string | string[] | boolean>): Reply => ({ pieces: [{ call: "job_start", args, id }] });
  // Each call's answer by whose call it is: a keeper's by its brief, every other call the lead's.
  const lists = new Map<string, Reply[]>([
    [tally, [{ pieces: [{ text: "Seven." }] }]],
    [count, [{ pieces: [{ text: "Twelve." }] }]],
    [
      "",
      [
        call("p-1", { agent: "keeper", brief: tally, for: "tally", leave: ["file:notes/b.md"], preview: true }),
        call("s-1", { agent: "keeper", brief: tally, for: "tally", leave: ["file:notes/b.md"] }),
        call("s-2", { agent: "keeper", brief: count, for: "count" }),
        { pieces: [{ text: "<reply>Two jobs go.</reply>" }] },
      ],
    ],
  ]);
  const route: Answer = (req) => {
    const user = req.messages.filter((message) => message.role === "user").map(textOf).join("\n");
    const own = [...lists].find(([brief]) => brief !== "" && user.includes(brief))?.[1] ?? lists.get("");
    const next = own?.shift();
    if (next === undefined) throw new Error("The fixture has no answer left for this call.");
    return next;
  };
  const chat = "chats/wren-hale/lighthouse/notes";
  const s = await harnessStage({ files: { ".agents/lead.md": lead, ".agents/keeper.md": keeper, [`${chat}/a.md`]: notes.a, [`${chat}/b.md`]: notes.b, [`${chat}/c.md`]: notes.c }, answers: Array.from({ length: 6 }, () => route) });

  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  await s.trace.seen(() => s.trace.of("job").filter((record) => record.event.job.state === "done").length >= 2);

  const answer = (callId: string): string => {
    for (const req of s.model.requests) {
      const found = req.messages.find((message) => message.role === "toolResult" && message.toolCallId === callId);
      if (found !== undefined) return textOf(found);
    }
    return "";
  };
  const a = tokensOf(notes.a, 3.2);
  expect(answer("p-1")).toBe([`Nobody was started. keeper, started for tally, would be handed ${a} tokens of what it is given by name.`, `file:notes/a.md: ${a} tokens, named by its definition.`, "file:notes/b.md: its definition names it, and you leave it out."].join("\n"));
  // Two jobs, not three: the preview made none. Each keeps its purpose, and what it left out, with its start.
  const jobs = new Map<string, JobView>();
  for (const told of s.told) if (told.kind === "job") jobs.set((told.payload as JobView).id, told.payload as JobView);
  const kept = [...jobs.values()].map((job) => ({ brief: job.brief, for: job.for, leave: job.leave }));
  expect(kept).toEqual([
    { brief: tally, for: "tally", leave: ["file:notes/b.md"] },
    { brief: count, for: "count", leave: undefined },
  ]);
  // Each job's agent is handed its definition's list for the purpose, and its start record names it.
  const started = s.trace.of("agent_started").filter((record) => record.agent?.definition === "keeper");
  expect(started.map((record) => [record.event.for, record.event.given]).sort()).toEqual([
    ["count", ["file:notes/a.md", "file:notes/b.md", "file:notes/c.md"]],
    ["tally", ["file:notes/a.md"]],
  ]);
  // A purpose its definition lacks is said after the answer.
  const second = [...jobs.values()].find((job) => job.brief === count);
  expect(answer("s-2")).toBe(`Job ${second?.id} was started: keeper works on it in the background.keeper has no purpose count: its purposes are tally. It was handed what its definition gives a start that names no purpose.`);
});

test("a job the user starts names a purpose and what to leave out as `job_start` does, and keeps them with the job", async () => {
  const keeper = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: []\ngiven: [file:notes/a.md, file:notes/b.md, file:notes/c.md]\npurposes: {tally: [file:notes/a.md, file:notes/b.md]}\n---\nFixture keeper: you count what you are asked to count.\n";
  const chat = "chats/wren-hale/lighthouse/notes";
  const s = await harnessStage({
    files: { ".agents/keeper.md": keeper, [`${chat}/a.md`]: "Fixture note a: seven bells hang in the tower.\n", [`${chat}/b.md`]: "Fixture note b: two of them are cracked.\n", [`${chat}/c.md`]: "Fixture note c: the rope is new.\n" },
    answers: [{ pieces: [{ text: "Seven." }] }, { pieces: [{ text: "Seven still." }] }],
  });
  try {
    const done = (count: number) => s.trace.seen(() => s.trace.of("job").filter((record) => record.event.job.state === "done").length >= count);
    const first = jobOf(await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Count the bells in the tower.", for: "tally", leave: ["file:notes/b.md"] }));
    await done(1);
    expect(first).toMatchObject({ agent: "keeper", for: "tally", leave: ["file:notes/b.md"] });
    // One that names none is handed `given:`, as before.
    const second = jobOf(await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Count them again." }));
    await done(2);
    expect({ for: second.for, leave: second.leave }).toEqual({ for: undefined, leave: undefined });
    const started = s.trace.of("agent_started").filter((record) => record.agent?.definition === "keeper");
    expect(started.map((record) => record.event.given)).toEqual([["file:notes/a.md"], ["file:notes/a.md", "file:notes/b.md", "file:notes/c.md"]]);
    expect(started[0]?.event.for).toBe("tally");
  } finally {
    await s.close();
  }
});
