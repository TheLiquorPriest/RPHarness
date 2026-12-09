// What two calls of one answer do to the same thing happens in the answer's order, now that Pi
// starts every call of an answer at once: a tool that changes things runs alone (RPH's own by their
// declarations, a host's unless it says it may run beside the others, `HostTool.parallel`), so an
// answer that holds one runs its calls one after another, in the order it made them. Two writes of
// one path leave the second's text; a write and a read of one path give the read what the order
// says, either way round; two changes of one record of the host's apply in order. Everything here
// is invented.
import { expect, test } from "bun:test";
import type { JsonValue } from "../../src/contract";
import type { Piece } from "../../src/testing/rig";
import { gate, type RecordedRequest, request, said, stage, textOf } from "./support";

const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [file_write, file_read, stock_add]\ngiven: [prompt:*]\n---\nFixture lead: you keep the stores.\n";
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

test("two calls of one answer that each change the same record of the host's, of a tool that says nothing of running beside others, apply in the answer's order: the second begins only once the first has ended", async () => {
  const record: { items: string[] } = { items: [] };
  const first = gate();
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
          const read = [...record.items];
          if (item === "rope") await first.opened;
          record.items = [...read, item];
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
  await s.trace.seen((one) => one.event.kind === "tool_started" && one.event.callId === "a-1");
  // Everything that can happen while the first runs has happened: the second has not begun.
  await s.clock.idle();
  expect(s.trace.of("tool_started").map((one) => one.event.callId)).toEqual(["a-1"]);
  first.open();
  expect((await turn).outcome.status).toBe("released");
  expect(record.items).toEqual(["rope", "lamp oil"]);
});
