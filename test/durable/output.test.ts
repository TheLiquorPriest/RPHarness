// What pi durable may put into a tool's result (the review of the seat, its finding 7): no output
// limit of its own bites (its default is 50 KiB and 2,000 lines), and no word of its own reaches a
// model: the diagnostics it renders after a result (`<harness>…</harness>`) are left out of every
// request rebuilt from the database, and a result it ended as cut off is marked for the loop's words.
// Every text is invented.
import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Cursor, EntryRecord } from "@earendil-works/pi-durable";
import { Seat } from "../../src/durable/seat";
import { CUT_RESULTS, entriesOf, natural, rebuilt } from "../../src/durable/view";
import { CHAT, request, said, stage, USER } from "../harness/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [tide_table]\n---\nFixture keeper.\n";

test("a tool's output past pi durable's own limits (3,000 lines, about 120 KB) reaches the model's next request whole, and is stored whole, with nothing of pi durable's after it", async () => {
  const output = Array.from({ length: 3000 }, (_, i) => `Fixture tide ${String(i).padStart(4, "0")}: low water at the causeway.`).join("\n");
  const s = await stage({
    durable: true,
    // With no door, so that the answer reaches the model whole, as pi durable's limits are what is held to it.
    config: "results:\n  doorTokens: ~\n",
    files: { ".agents/keeper.md": KEEPER },
    tools: { tide_table: { tier: "read", description: "Fixture: the tide table.", run: async () => said(output) } },
    answers: [{ pieces: [{ call: "tide_table", args: {}, id: "t-1" }] }, { pieces: [{ text: "<reply>Low water at noon.</reply>" }] }],
  });
  const { outcome } = await s.turn(request("t1", { lead: "keeper" }));
  expect(outcome.status).toBe("released");
  const asked = JSON.stringify(s.model.requests[1]!.messages);
  expect(asked).toContain(JSON.stringify(output).slice(1, -1));
  expect(asked).not.toContain("<harness>");
  // What a request rebuilt from the database would read: the result as pi durable stored it.
  const file = await s.env.durable!.earlier({ user: USER, chat: CHAT, session: "s1" });
  await s.restart(true);
  const seat = await Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: () => undefined });
  try {
    const stored: unknown[] = [];
    let cursor: Cursor | undefined;
    for (;;) {
      const page = await seat.harness.commit((tx) => tx.scanConversations({}, 500, cursor), BACKGROUND_CONTEXT);
      for (const record of page.items) {
        const conversation = await seat.harness.conversation(record.id, BACKGROUND_CONTEXT);
        for (const entry of await entriesOf(conversation!, BACKGROUND_CONTEXT)) if (entry.kind === "pi.tool-result") stored.push(entry.model?.[0]);
      }
      if (page.next === undefined) break;
      cursor = page.next;
    }
    expect(stored).toEqual([expect.objectContaining({ toolName: "tide_table", content: [{ type: "text", text: output }] })]);
  } finally {
    await seat.close();
  }
});

test("a result rebuilt from the database leaves out the diagnostics pi durable rendered after it, and one it ended as cut off is marked for the loop's words", () => {
  const call = { role: "assistant", content: [{ type: "toolCall", id: "c-1", name: "tide_table", arguments: {} }], stopReason: "toolUse" };
  const result = (code: string): EntryRecord =>
    ({
      id: 2,
      kind: "pi.tool-result",
      data: { diagnostics: [{ severity: "warning", code, message: "Fixture: pi durable's own words." }] },
      model: [{ role: "toolResult", toolCallId: "c-1", toolName: "tide_table", isError: false, content: [{ type: "text", text: "Fixture: low water." }, { type: "text", text: "<harness>\n[warning] Fixture: pi durable's own words.\n</harness>" }] }],
    }) as unknown as EntryRecord;
  for (const [code, cut] of [["output_truncated", false], ["interrupted", true]] as const) {
    const read = natural([{ id: 1, kind: "pi.assistant", model: [call] } as unknown as EntryRecord, result(code)]);
    expect(read).toHaveLength(2);
    const message = read[1]!.message;
    expect(JSON.stringify(message)).not.toContain("<harness>");
    expect(message).toMatchObject({ role: "toolResult", content: [{ type: "text", text: "Fixture: low water." }] });
    expect(CUT_RESULTS.has(message)).toBe(cut);
  }
});

test("an answer that stopped at its length with nothing written, kept by pi durable before any record of the work, is no part of the work rebuilt from the database; one that holds words is, though its provider reported no output", () => {
  const usage = (output: number) => ({ input: 64_000, output, cacheRead: 0, cacheWrite: 0, totalTokens: 64_000 + output, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
  const input = { id: 1, kind: "rph.input", model: [{ role: "user", content: "Fixture: count the crates.", timestamp: 0 }] } as unknown as EntryRecord;
  const cut = { id: 2, kind: "pi.assistant", model: [{ role: "assistant", content: [], stopReason: "length", usage: usage(0) }] } as unknown as EntryRecord;
  const said = { id: 3, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "Fixture: forty crates." }], stopReason: "length", usage: usage(0) }] } as unknown as EntryRecord;
  const thought = { id: 4, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "thinking", thinking: "Fixture: count again." }], stopReason: "length", usage: usage(0) }] } as unknown as EntryRecord;
  expect(rebuilt([input, cut]).map((message) => message.role)).toEqual(["user"]);
  expect(natural([input, cut, said, thought]).map(({ item }) => item.e)).toEqual([1, 3, 4]);
});
