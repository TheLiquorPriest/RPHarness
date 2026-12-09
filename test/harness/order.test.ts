// What two calls of one answer do to the same thing happens in the answer's order, now that Pi
// starts every call of an answer at once: each tool says in its own declaration what a call of it
// reads or changes (`LoopTool.touches`: a path, the agent's list, its windows), and a call waits,
// before it runs, for the earlier calls of its answer that name the same thing; a host's tool that
// says nothing of it names one thing every such tool names (`HostTool.parallel` lets one run beside
// anything). Calls that name different things, or nothing, run beside each other. Two writes of one
// path leave the second's text; a write and a read of one path give the read what the order says,
// either way round; two changes of one record of the host's apply in order; a write, a read of
// another path and a read of the same path in one answer; two writes to two paths at work at the
// same time; a `todo` beside two `delegate` calls, the two helpers at work at the same time. A call
// names the thing itself, not the way it was written: one file by any spelling of its path, one
// character by its name or the host's id for it; one helper whether it is spoken to or dropped. A
// say finds whom it names at its own call.
// Everything here is invented.
import { expect, test } from "bun:test";
import type { JsonValue } from "../../src/contract";
import type { Answer, Piece } from "../../src/testing/rig";
import { gate, type RecordedRequest, request, said, stage, textOf } from "./support";

const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [file_write, file_read, stock_add, todo, delegate]\ngiven: [prompt:*]\n---\nFixture lead: you keep the stores.\n";
const HELPER = "---\nname: helper\ndescription: Fixture helper.\nmodel: default\ntools: []\n---\nFixture helper: you count what you are sent to count.\n";
const PATH = "persistent-workspace/stores.md";
const REPLY = { pieces: [{ text: "<reply>The stores are counted.</reply>" }] };

/** What a call of the turn answered, as the model read it in the request after it. */
function answerTo(requests: readonly RecordedRequest[], callId: string): string {
  const message = requests[1]?.messages.find((one) => one.role === "toolResult" && one.toolCallId === callId);
  return message === undefined ? "" : textOf(message);
}

test("two file_write calls of one answer to one path leave the second's text", async () => {
  const s = await stage({
    files: { ".agents/lead.md": LEAD },
    answers: [
      {
        pieces: [
          { call: "file_write", args: { path: PATH, op: "write", text: "Fixture stores: forty barrels.\n" }, id: "w-1" },
          { call: "file_write", args: { path: PATH, op: "write", text: "Fixture stores: thirty barrels.\n" }, id: "w-2" },
        ],
      },
      REPLY,
    ],
  });
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const kept = await s.host.files.read(request("t1").scope, PATH);
  expect(kept.status === "read" ? kept.text : "").toBe("Fixture stores: thirty barrels.\n");
});

test("a write and a read of one path in one answer give the read what the answer's order says, either way round", async () => {
  for (const [first, second, seen] of [
    ["write", "read", "Fixture stores: thirty barrels."],
    ["read", "write", "Fixture stores: forty barrels."],
  ] as const) {
    const s = await stage({
      files: { ".agents/lead.md": LEAD },
      answers: [
        {
          pieces: [first, second].map((op): Piece => (op === "write" ? { call: "file_write", args: { path: PATH, op: "write", text: "Fixture stores: thirty barrels.\n" }, id: "w-1" } : { call: "file_read", args: { path: PATH }, id: "r-1" })),
        },
        REPLY,
      ],
    });
    // What the stores said before the turn.
    await s.host.files.write(request("t1").scope, PATH, { op: "write", text: "Fixture stores: forty barrels.\n" }, "harness");
    expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
    expect(answerTo(s.model.requests, "r-1")).toContain(seen);
    await s.close();
  }
});

test("two calls of one answer that each change the same record of the host's, of a tool that says nothing of running beside others, apply in the answer's order: the second's tool runs only once the first's has ended", async () => {
  const record: { items: string[] } = { items: [] };
  const ran: string[] = [];
  const first = gate();
  const roped = gate();
  const s = await stage({
    files: { ".agents/lead.md": LEAD },
    tools: {
      stock_add: {
        tier: "write",
        lane: "stores",
        description: "Fixture: adds an item to the stores' record.",
        parameters: { properties: { item: { type: "string" } }, required: ["item"] },
        // It reads the record, waits (the first call, until the test lets it go on), and writes it back with the item added: two at once would lose one.
        run: async (args: JsonValue) => {
          const item = typeof args === "object" && args !== null && !Array.isArray(args) ? String(args["item"]) : "";
          ran.push(`began ${item}`);
          const read = [...record.items];
          if (item === "rope") {
            roped.open();
            await first.opened;
          }
          record.items = [...read, item];
          ran.push(`ended ${item}`);
          return said("Added.");
        },
      },
    },
    answers: [
      {
        pieces: [
          { call: "stock_add", args: { item: "rope" }, id: "a-1" },
          { call: "stock_add", args: { item: "lamp oil" }, id: "a-2" },
        ],
      },
      REPLY,
    ],
  });
  const turn = s.turn(request("t1", { lead: "lead" }));
  await roped.opened;
  await s.trace.seen((one) => one.event.kind === "tool_started" && one.event.callId === "a-2");
  // Everything that can happen while the first's tool runs has happened: both calls have begun, and the second's tool has not run.
  await s.clock.idle();
  expect(ran).toEqual(["began rope"]);
  first.open();
  expect((await turn).outcome.status).toBe("released");
  expect(ran).toEqual(["began rope", "ended rope", "began lamp oil", "ended lamp oil"]);
  expect(record.items).toEqual(["rope", "lamp oil"]);
});

test("two file_write calls of one answer to two paths are at work at the same time", async () => {
  const both = gate();
  const writing: string[] = [];
  const s = await stage({
    files: { ".agents/lead.md": LEAD },
    // The files themselves, as the host keeps them: a write waits until both are at work.
    filesPort: (inner) => ({
      ...inner,
      write: async (scope, path, op, by) => {
        if (by !== "harness" && path.startsWith("persistent-workspace/")) {
          writing.push(path);
          if (writing.length === 2) both.open();
          await both.opened;
        }
        return inner.write(scope, path, op, by);
      },
    }),
    answers: [
      {
        pieces: [
          { call: "file_write", args: { path: "persistent-workspace/rope.md", op: "write", text: "Fixture rope: four coils.\n" }, id: "w-1" },
          { call: "file_write", args: { path: "persistent-workspace/oil.md", op: "write", text: "Fixture oil: two casks.\n" }, id: "w-2" },
        ],
      },
      REPLY,
    ],
  });
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(writing.toSorted()).toEqual(["persistent-workspace/oil.md", "persistent-workspace/rope.md"]);
});

test("a write, a read of another path and a read of the same path in one answer: the read of the other path does not wait for the write, and the read of the same path reads what was written", async () => {
  const written = gate();
  const read: string[] = [];
  const s = await stage({
    files: { ".agents/lead.md": LEAD },
    filesPort: (inner) => ({
      ...inner,
      write: async (scope, path, op, by) => {
        // The write waits until the read of the other path has been made.
        if (by !== "harness" && path === PATH) await written.opened;
        return inner.write(scope, path, op, by);
      },
      // A file is read by its bytes, whole: that read is the call's.
      readBytes: async (scope, path, span) => {
        if (path === "persistent-workspace/oil.md" && span === undefined) {
          read.push(path);
          written.open();
        }
        return inner.readBytes(scope, path, span);
      },
    }),
    answers: [
      {
        pieces: [
          { call: "file_write", args: { path: PATH, op: "write", text: "Fixture stores: thirty barrels.\n" }, id: "w-1" },
          { call: "file_read", args: { path: "persistent-workspace/oil.md" }, id: "r-1" },
          { call: "file_read", args: { path: PATH }, id: "r-2" },
        ],
      },
      REPLY,
    ],
  });
  await s.host.files.write(request("t1").scope, "persistent-workspace/oil.md", { op: "write", text: "Fixture oil: two casks.\n" }, "harness");
  await s.host.files.write(request("t1").scope, PATH, { op: "write", text: "Fixture stores: forty barrels.\n" }, "harness");
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(read).toEqual(["persistent-workspace/oil.md"]);
  expect(answerTo(s.model.requests, "r-1")).toContain("Fixture oil: two casks.");
  expect(answerTo(s.model.requests, "r-2")).toContain("Fixture stores: thirty barrels.");
});

test("a todo beside two delegate calls in one answer: the two helpers are at work at the same time", async () => {
  const both = gate();
  let helping = 0;
  // A helper's request is answered once both helpers have asked: two at work at once, or neither answers. The lead's last request is answered with the reply.
  const answer: Answer = async (req) => {
    if (!req.messages.some((message) => textOf(message).includes("Fixture brief:"))) return REPLY;
    helping += 1;
    if (helping === 2) both.open();
    await both.opened;
    return { pieces: [{ text: "Fixture count: done." }] };
  };
  const s = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/helper.md": HELPER },
    answers: [
      {
        pieces: [
          { call: "todo", args: { items: [{ text: "Count the rope" }, { text: "Count the oil" }] }, id: "t-1" },
          { call: "delegate", args: { agent: "helper", brief: "Fixture brief: count the rope." }, id: "d-1" },
          { call: "delegate", args: { agent: "helper", brief: "Fixture brief: count the oil." }, id: "d-2" },
        ],
      },
      answer,
      answer,
      answer,
    ],
  });
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(helping).toBe(2);
});

test("two writes of one answer to one file written two ways apply in the answer's order: the second waits for the first to end, and its text stays", async () => {
  for (const second of ["./persistent-workspace/rope.md", "/persistent-workspace/rope.md", "persistent-workspace//rope.md"]) {
    const begun = gate();
    const held = gate();
    const order: string[] = [];
    const s = await stage({
      files: { ".agents/lead.md": LEAD },
      // The files themselves, as the host keeps them: the first write is held once it has begun.
      filesPort: (inner) => ({
        ...inner,
        write: async (scope, path, op, by) => {
          const text = "text" in op ? op.text : "";
          if (by !== "harness" && text === "Fixture rope: four coils.\n") {
            order.push("first begins");
            begun.open();
            await held.opened;
          }
          if (by !== "harness") order.push(text);
          return inner.write(scope, path, op, by);
        },
      }),
      answers: [
        {
          pieces: [
            { call: "file_write", args: { path: "persistent-workspace/rope.md", op: "write", text: "Fixture rope: four coils.\n" }, id: "w-1" },
            { call: "file_write", args: { path: second, op: "write", text: "Fixture rope: two coils.\n" }, id: "w-2" },
          ],
        },
        REPLY,
      ],
    });
    const turn = s.turn(request("t1", { lead: "lead" }));
    await begun.opened;
    // Everything that can happen while the first write is held has happened: the second has not begun.
    await s.clock.idle();
    expect(order).toEqual(["first begins"]);
    held.open();
    expect((await turn).outcome.status).toBe("released");
    expect(order).toEqual(["first begins", "Fixture rope: four coils.\n", "Fixture rope: two coils.\n"]);
    const kept = await s.host.files.read(request("t1").scope, "persistent-workspace/rope.md");
    expect(kept.status === "read" ? kept.text : "").toBe("Fixture rope: two coils.\n");
    await s.close();
  }
});

test("two says of one answer to one character, by its name and by the host's id for it, take effect in the answer's order: each is heard by a stretch of its own, the second once the first has answered", async () => {
  const id = "kc-41";
  const name = "Ilse Marrow";
  const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
  const CHARACTER = "---\nname: character\ndescription: Fixture character.\nmodel: default\nstanding: true\ntools: []\n---\nFixture character: you are {{plays}}.\n";
  const answered = gate();
  // Standing sessions run on a session's database: in memory there are none to speak to.
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/character.md": CHARACTER },
    names: { agent: () => ({}), played: async (_scope, plays) => (plays === name || plays === id ? { id, name } : undefined) },
    answers: [
      {
        pieces: [
          { call: "say", args: { to: `@character:${name}`, text: "Fixture words: where is the key?", wait: true }, id: "s-1" },
          { call: "say", args: { to: `@character:${id}`, text: "Fixture words: and the lamp?", wait: true }, id: "s-2" },
        ],
      },
      // The first stretch's answer is held until everything that can happen meanwhile has happened.
      async () => (await answered.opened, { pieces: [{ text: "Fixture Ilse: under the mat." }] }),
      { pieces: [{ text: "Fixture Ilse: on the sill." }] },
      { pieces: [{ text: "<reply>Ilse answers.</reply>" }] },
    ],
  });
  const turn = s.turn(request("t1", { lead: "chief" }));
  await s.trace.seen((record) => record.event.kind === "stretch_began");
  await s.clock.idle();
  expect(s.trace.of("stretch_began")).toHaveLength(1);
  answered.open();
  expect((await turn).outcome.status).toBe("released");
  const began = s.trace.of("stretch_began").map((record) => record.event.stretch.key);
  expect(began).toEqual([`character:${id}`, `character:${id}`]);
  const asked = (nth: number) => s.model.requests[nth]!.messages.map((message) => textOf(message)).join("\n");
  expect(asked(1)).toContain("Fixture words: where is the key?");
  expect(asked(1)).not.toContain("Fixture words: and the lamp?");
  expect(asked(2)).toContain("Fixture words: and the lamp?");
  await s.close();
});

test("a message to a helper and a drop of it in one answer take effect in the answer's order: the drop waits for the message's answer", async () => {
  const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [delegate, agent_message, agent_drop]\ngiven: [prompt:*]\n---\nFixture lead: you run the turn.\n";
  const held = gate();
  const s = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/helper.md": HELPER },
    answers: [
      { pieces: [{ call: "delegate", args: { agent: "helper", brief: "Fixture brief: count the barrels." }, id: "d-1" }] },
      { pieces: [{ text: "Fixture helper: forty barrels." }] },
      {
        pieces: [
          { call: "agent_message", args: { agent: "helper-1", message: "Fixture: count them again." }, id: "m-1" },
          { call: "agent_drop", args: { agent: "helper-1" }, id: "x-1" },
        ],
      },
      // The helper's answer to the message is held until everything that can happen meanwhile has happened.
      async () => (await held.opened, { pieces: [{ text: "Fixture helper: forty-one barrels." }] }),
      REPLY,
    ],
  });
  const turn = s.turn(request("t1", { lead: "lead" }));
  await s.trace.seen((record) => record.event.kind === "tool_started" && record.event.callId === "m-1");
  await s.clock.idle();
  expect(s.trace.of("tool_ended").map((record) => record.event.callId)).not.toContain("x-1");
  held.open();
  expect((await turn).outcome.status).toBe("released");
  // The drop ran once the message had its answer: it ended after the helper answered the message. The two calls' steps after their tools (the rules on each answer) then end in either order.
  const records = s.trace.records;
  const answered = records.findLastIndex((record) => record.event.kind === "call_ended" && record.agent?.definition === "helper");
  expect(s.trace.of("tool_ended").map((record) => record.event.callId)).toEqual(expect.arrayContaining(["m-1", "x-1"]));
  expect(records.findIndex((record) => record.event.kind === "tool_ended" && record.event.callId === "x-1")).toBeGreaterThan(answered);
  await s.close();
});

test("a say finds whom it names at its own call: a character the host comes to know after the turn's first say is reached by its second", async () => {
  let known = false;
  const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
  const CHARACTER = "---\nname: character\ndescription: Fixture character.\nmodel: default\nstanding: true\ntools: []\n---\nFixture character: you are {{plays}}.\n";
  // Standing sessions run on a session's database: in memory there are none to speak to.
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/character.md": CHARACTER },
    names: { agent: () => ({}), played: async (_scope, plays) => (known && plays === "Newt Arden" ? { id: "kc-77", name: "Newt Arden" } : undefined) },
    answers: [
      { pieces: [{ call: "say", args: { to: "@character:Newt Arden", text: "Fixture words: are you there?", wait: true }, id: "s-1" }] },
      // The host comes to know her between the turn's two answers.
      async () => ((known = true), { pieces: [{ call: "say", args: { to: "@character:Newt Arden", text: "Fixture words: and now?", wait: true }, id: "s-2" }] }),
      { pieces: [{ text: "Fixture Newt: here." }] },
      REPLY,
    ],
  });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(s.trace.of("stretch_began").map((record) => record.event.stretch.key)).toEqual(["character:kc-77"]);
  expect(answerTo(s.model.requests.slice(2), "s-2")).toContain("Fixture Newt: here.");
  await s.close();
});

test("a write and a find of the folder that holds it, in one answer: the find waits for the write, and finds what was written", async () => {
  const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [file_write, file_find]\ngiven: [prompt:*]\n---\nFixture lead: you keep the stores.\n";
  const begun = gate();
  const held = gate();
  const s = await stage({
    files: { ".agents/lead.md": LEAD },
    // The files themselves, as the host keeps them: the write is held once it has begun.
    filesPort: (inner) => ({
      ...inner,
      write: async (scope, path, op, by) => {
        if (by !== "harness" && path.endsWith("tar.md")) {
          begun.open();
          await held.opened;
        }
        return inner.write(scope, path, op, by);
      },
    }),
    answers: [
      {
        pieces: [
          { call: "file_write", args: { path: "persistent-workspace/stores/tar.md", op: "write", text: "Fixture tar: six pots.\n" }, id: "w-1" },
          { call: "file_find", args: { by: "list", path: "persistent-workspace/stores" }, id: "f-1" },
        ],
      },
      REPLY,
    ],
  });
  const turn = s.turn(request("t1", { lead: "lead" }));
  await begun.opened;
  await s.clock.idle();
  expect(s.trace.of("tool_ended").map((record) => record.event.callId)).toEqual([]);
  held.open();
  expect((await turn).outcome.status).toBe("released");
  expect(answerTo(s.model.requests, "f-1")).toContain("tar.md");
  await s.close();
});
