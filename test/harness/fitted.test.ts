// A picture a tool answers with is fitted to what the agent's model takes before the model reads it
// (4.84), through the one picture processor of the harness (`Images`): a picture wider than any model
// takes reaches the next request no wider than the limits. Every text and picture is invented.
import { expect, test } from "bun:test";
import { png, request, stage } from "./support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_photo]\n---\nFixture keeper.\n";

test.failing("a picture of a tool's answer wider than the model takes reaches the model fitted to its limits (fails today: the picture reaches it as the tool gave it; turned plain by 4.84)", async () => {
  const wide = Buffer.from(png(2100, 1)).toString("base64");
  const s = await stage({
    files: { ".agents/keeper.md": KEEPER },
    tools: { lamp_photo: { tier: "read", description: "Fixture: a picture of the lamp room.", run: async () => ({ content: [{ type: "text", text: "The lamp room." }, { type: "image", data: wide, mimeType: "image/png" }] }) } },
    answers: [{ pieces: [{ call: "lamp_photo", args: {}, id: "p-1" }] }, { pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }],
  });
  expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
  const answered = s.model.requests[1]!.messages.find((message) => message.role === "toolResult");
  const picture = answered?.content.find((part) => part.type === "image");
  expect(picture?.type).toBe("image");
  const bytes = Buffer.from(picture?.type === "image" ? picture.data : "", "base64");
  // A PNG's width is the first four bytes of its header, after the eight of its signature and the eight of the header's own length and type.
  expect(bytes.readUInt32BE(16)).toBeLessThanOrEqual(2000);
});
