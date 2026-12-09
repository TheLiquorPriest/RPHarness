// The tools a conversation of the seat holds are Pi's own (4.84): each declared to Pi Durable with
// the description and the schema the agent holds, so that what Pi keeps of a conversation (its
// system entries, from which a request rebuilt from the database is made) says what each tool is
// and takes. Every text is invented.
import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Cursor } from "@earendil-works/pi-durable";
import { Seat } from "../../src/durable/seat";
import { entriesOf } from "../../src/durable/view";
import { CHAT, request, said, stage, USER } from "../harness/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [tide_table]\n---\nFixture keeper.\n";

test.failing("the tools Pi Durable keeps declared for a conversation are each the agent's own, with its description and its schema, none hollow (fails today: the seat declares each tool with no description and an open schema; turned plain by 4.84)", async () => {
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
