// A picture a tool answers with is fitted to what the agent's model takes before the model reads it
// (4.84), through the one picture processor of the harness (`Images`): a picture wider than any model
// takes reaches the next request no wider than the limits. A picture fitted comes out the same bytes
// however often it is fitted, and by whichever processor of the harness's: so a host's picture
// fitted again at each turn, or by a process started again, gives every request the same bytes, and
// the provider's cached start holds without keeping the fitted picture anywhere (the ruling on
// commit 8). Every text and picture is invented.
import { expect, test } from "bun:test";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";
import type { Log } from "../../src/contract";
import { Images } from "../../src/harness/images";
import { png, request, stage } from "./support";

const QUIET: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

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

test("one picture fitted twice by two processors, and again by the first, gives the same bytes each time: past the limits one way, both ways, and within them", async () => {
  for (const [width, height] of [
    [3000, 2200],
    [2600, 900],
    [1200, 800],
  ] as const) {
    const picture = png(width, height);
    const first = (await new Images(QUIET).processor())!;
    const second = (await new Images(QUIET).processor())!;
    const fitted = await Promise.all([first, second, first].map((processor) => fitImage(picture, "image/png", DEFAULT_IMAGE_LIMITS, processor)));
    expect(fitted.every((one) => one.kind === "fitted")).toBe(true);
    expect(new Set(fitted.map((one) => (one.kind === "fitted" ? `${one.image.mimeType} ${one.image.data}` : one.note))).size).toBe(1);
  }
});
