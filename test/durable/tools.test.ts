// The tools a conversation of the seat holds are Pi's own (4.84): each declared to Pi Durable with
// the description and the schema the agent holds, so that what Pi keeps of a conversation (its
// system entries, from which a request rebuilt from the database is made) says what each tool is
// and takes; two agents on one seat that hold a tool of one name differently are each offered it
// as their own, and their requests declare it so; and what the seat registers a tool as is its
// declaration to every agent of the run, whichever agent holds it first, so that a conversation
// without its agent's wraps is never handed another agent's words; and a tool found through
// `tool_use` runs as a call of Pi's own, nested under its carrier's. Every text is invented.
import { expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import type { Cursor } from "@earendil-works/pi-durable";
import { Seat } from "../../src/durable/seat";
import { entriesOf } from "../../src/durable/view";
import { memorySeat } from "../../src/testing/rig";
import { CHAT, request, said, stage, USER } from "../harness/support";
import { rigAgent, tool, user } from "../loop/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [tide_table]\n---\nFixture keeper.\n";

test("the tools Pi Durable keeps declared for a conversation are each the agent's own, with its description and its schema, none hollow", async () => {
  const s = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER },
    tools: { tide_table: { tier: "read", description: "Fixture: the tide table for a day.", parameters: { properties: { day: { type: "integer" } }, required: ["day"] }, run: async () => said("High water at noon.") } },
    answers: [{ pieces: [{ call: "tide_table", args: { day: 3 }, id: "t-1" }] }, { pieces: [{ text: "<reply>High water at noon.</reply>" }] }],
  });
  expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
  const file = await s.env.durable!.file({ user: USER, chat: CHAT, session: "s1" });
  await s.restart(true);
  const seat = await Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: () => undefined });
  try {
    const declared: { name: string; description: string; parameters: unknown }[] = [];
    let cursor: Cursor | undefined;
    for (;;) {
      const page = await seat.harness.commit((tx) => tx.scanConversations({}, 500, cursor), BACKGROUND_CONTEXT);
      for (const record of page.items) {
        const conversation = await seat.harness.conversation(record.id, BACKGROUND_CONTEXT);
        for (const entry of await entriesOf(conversation!, BACKGROUND_CONTEXT)) {
          if (entry.kind !== "pi.system") continue;
          const added = (entry.model?.[0] as { toolsAdded?: { name: string; description: string; parameters: unknown }[] } | undefined)?.toolsAdded ?? [];
          declared.push(...added);
        }
      }
      if (page.next === undefined) break;
      cursor = page.next;
    }
    const tide = declared.filter((tool) => tool.name === "tide_table");
    expect(tide.length).toBeGreaterThan(0);
    for (const tool of declared) expect(tool.description).not.toBe("");
    for (const tool of tide) {
      expect(tool.description).toBe("Fixture: the tide table for a day.");
      expect(tool.parameters).toMatchObject({ type: "object", properties: { day: { type: "integer" } }, required: ["day"] });
    }
  } finally {
    await seat.close();
  }
});

test("two agents on one seat that hold a tool of one name differently are each offered it, and declare it in their requests, as their own agent holds it", async () => {
  const rig = await memorySeat();
  try {
    const plain = tool("tide_table", async () => said("High water at noon."));
    const worded = { ...plain, description: "Fixture: the harbour master's own tide table.", parameters: { type: "object", properties: { day: { type: "integer" } }, required: ["day"] }, general: { description: plain.description, parameters: plain.parameters } };
    const first = await rigAgent({ id: "keeper-1", definition: "keeper" }, [{ pieces: [{ text: "Noted." }] }], { tools: [plain], loop: await rig.loop("keeper-1") });
    const second = await rigAgent({ id: "master-1", definition: "master" }, [{ pieces: [{ text: "Noted." }] }], { tools: [worded], loop: await rig.loop("master-1") });
    await first.clock.settle(first.runner.start({ messages: [user("The tide?")] }).done);
    await second.clock.settle(second.runner.start({ messages: [user("The tide?")] }).done);
    const declared = (requests: typeof first.scripted.requests) => requests[0]!.tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
    expect(declared(first.scripted.requests)).toEqual([{ name: "tide_table", description: plain.description, parameters: plain.parameters }]);
    expect(declared(second.scripted.requests)).toEqual([{ name: "tide_table", description: worded.description, parameters: worded.parameters }]);
  } finally {
    await rig.close();
  }
});

test("what a seat registers a tool as is its declaration to every agent, whichever agent holds it first; a conversation without its agent's wraps is handed that, never another agent's words", async () => {
  const general = { description: "Fixture: the tide table, as every agent is told it.", parameters: { type: "object", properties: { day: { type: "integer" } } } };
  const keeper = tool("tide_table", async () => said("High water at noon."), { description: "Fixture: the keeper's own tide table.", general });
  const master = tool("tide_table", async () => said("High water at noon."), { description: "Fixture: the harbour master's own tide table.", parameters: { type: "object", properties: { day: { type: "integer" }, port: { type: "string" } } }, general });
  const bases: unknown[] = [];
  for (const order of [[keeper, master], [master, keeper]]) {
    const rig = await memorySeat();
    try {
      for (const [at, held] of order.entries()) {
        const agent = await rigAgent({ id: `agent-${at}`, definition: `agent-${at}` }, [{ pieces: [{ text: "Noted." }] }], { tools: [held], loop: await rig.loop(`agent-${at}`) });
        await agent.clock.settle(agent.runner.start({ messages: [user("The tide?")] }).done);
      }
      // A conversation that selects no agent's wraps: what it is handed of the tool is what the seat registered.
      const bare = await rig.seat.harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
      const named = [{ name: "tide_table" }] as unknown as ToolRegistration[];
      await bare.configure({ tools: named, modelTools: named }, BACKGROUND_CONTEXT);
      const [offered] = (await bare.agent(BACKGROUND_CONTEXT)).tools;
      bases.push({ description: offered?.description, parameters: offered?.parameters });
    } finally {
      await rig.close();
    }
  }
  expect(bases).toEqual([general, general]);
});

test("a tool found through tool_use runs as a call of Pi's own, nested under its carrier's call, as itself", async () => {
  const lead = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [tool_search, tool_use]\n---\nFixture lead.\n";
  const s = await stage({
    durable: true,
    files: { ".agents/lead.md": lead },
    tools: { anchor_drop: { tier: "read", family: "harbour", description: "Fixture: says whether the anchor holds.", parameters: { properties: { depth: { type: "integer" } } }, run: async () => said("It holds.") } },
    answers: [{ pieces: [{ call: "tool_use", args: { name: "anchor_drop", args: { depth: 4 } }, id: "u-1" }] }, { pieces: [{ text: "<reply>It holds.</reply>" }] }],
  });
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const file = await s.env.durable!.file({ user: USER, chat: CHAT, session: "s1" });
  await s.restart(true);
  const db = new DatabaseSync(file);
  try {
    // Pi's own record of each tool call it ran: the carrier's, and the found tool's beneath it.
    const calls = db.prepare("select record from tasks where kind = 'pi.tool'").all().map((row) => (JSON.parse((row as { record: string }).record) as { input: Record<string, unknown> }).input);
    expect(calls).toEqual([
      { kind: "model", assistant: expect.any(Number), callId: "u-1" },
      { kind: "nested", parent: expect.any(Number), parentCallId: "u-1", key: "found", call: { type: "toolCall", id: "u-1/found", name: "anchor_drop", arguments: { depth: 4 } } },
    ]);
  } finally {
    db.close();
  }
});
