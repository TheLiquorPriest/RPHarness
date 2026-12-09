// A picture a tool answers with is fitted to what the agent's model takes before the model reads it
// (4.84), through the one picture processor of the harness (`Images`) and Pi's own fitting: a picture
// wider than any model takes reaches the next request no wider than the limits, one that cannot be
// made ready is left out, and the answer says so in the harness's words. A host's picture is fitted
// the same way, one left out standing as a line in its place. A picture fitted comes out the same bytes
// however often it is fitted, and by whichever processor of the harness's: so a host's picture
// fitted again at each turn, or by a process started again, gives every request the same bytes, and
// the provider's cached start holds without keeping the fitted picture anywhere (the ruling on
// commit 8). Every text and picture is invented.
import { expect, spyOn, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";
import type { JsonValue, Log } from "../../src/contract";
import { Images } from "../../src/harness/images";
import { LEAD_FILE } from "../lead-file";
import { png, request, stage } from "./support";

const QUIET: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_photo]\n---\nFixture keeper.\n";

/** A picture of `width` by `height`, as a tool or a prompt gives one. */
function picture(width: number, height: number) {
  return { type: "image" as const, data: Buffer.from(png(width, height)).toString("base64"), mimeType: "image/png" };
}

/** A picture whose bytes are no picture: nothing can make it ready. */
const BROKEN = { type: "image" as const, data: Buffer.from("Fixture: not a picture at all.").toString("base64"), mimeType: "image/png" };

/** The width a PNG says it is: the first four bytes of its header, after the eight of its signature and the eight of the header's own length and type. */
function widthOf(data: string): number {
  return Buffer.from(data, "base64").readUInt32BE(16);
}

/** What the model reads of the keeper's one call to `lamp_photo`, whose answer is `content`. */
async function answered(content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[]) {
  const s = await stage({
    files: { ".agents/keeper.md": KEEPER },
    tools: { lamp_photo: { tier: "read", description: "Fixture: a picture of the lamp room.", run: async () => ({ content }) } },
    answers: [{ pieces: [{ call: "lamp_photo", args: {}, id: "p-1" }] }, { pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }],
  });
  try {
    expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
    return s.model.requests[1]!.messages.find((message) => message.role === "toolResult")?.content ?? [];
  } finally {
    await s.close();
  }
}

test("a picture of a tool's answer wider than the model takes reaches the model fitted to its limits, said so after the answer", async () => {
  const read = await answered([{ type: "text", text: "The lamp room." }, picture(2100, 1)]);
  const fitted = read.find((part) => part.type === "image");
  expect(fitted?.type === "image" ? widthOf(fitted.data) : 0).toBeLessThanOrEqual(2000);
  expect(read.at(-1)).toEqual({ type: "text", text: "[The pictures in lamp_photo's answer were fitted to what your model takes: made smaller, converted, or left out where one could not be made ready. Pictures it holds now: 1.]" });
});

test("of a tool's pictures, one that cannot be made ready is left out, and the line says how many it holds and how many were left out", async () => {
  const two = await answered([picture(2100, 1), BROKEN, picture(2200, 1)]);
  expect(two.filter((part) => part.type === "image")).toHaveLength(2);
  expect(two.at(-1)).toEqual({ type: "text", text: "[The pictures in lamp_photo's answer were fitted to what your model takes: made smaller, converted, or left out where one could not be made ready. Pictures it holds now: 2. Pictures left out: 1.]" });
  const none = await answered([{ type: "text", text: "The lamp room." }, BROKEN, BROKEN]);
  expect(none.filter((part) => part.type === "image")).toHaveLength(0);
  expect(none.at(-1)).toEqual({ type: "text", text: "[The pictures in lamp_photo's answer were fitted to what your model takes: made smaller, converted, or left out where one could not be made ready. Pictures left out: 2.]" });
});

test("a tool's pictures the model takes as they are reach it as they came, and nothing is said of them", async () => {
  const given = picture(40, 30);
  const read = await answered([{ type: "text", text: "The lamp room." }, given]);
  expect(read).toEqual([{ type: "text", text: "The lamp room." }, given]);
});

test("a picture of the host's prompt is fitted to what the model takes, and one that cannot be made ready stands as its line in its place, the message's other parts as they were", async () => {
  const s = await stage({ files: { ".agents/lead.md": LEAD_FILE }, answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] });
  try {
    const prompt = [{ role: "user" as const, content: [{ type: "text" as const, text: "Fixture: the lamp room, and the stair." }, picture(2100, 1), BROKEN] }];
    expect((await s.turn(request("t1", { lead: "lead", prompt }))).outcome.status).toBe("released");
    const sent = s.model.requests[0]!.messages.find((message) => message.role === "user" && Array.isArray(message.content) && message.content.some((part) => part.type === "text" && part.text === "Fixture: the lamp room, and the stair."));
    const parts = sent?.role === "user" && Array.isArray(sent.content) ? sent.content : [];
    expect(parts).toHaveLength(3);
    expect(parts[1]?.type === "image" ? widthOf(parts[1].data) : 0).toBeLessThanOrEqual(2000);
    expect(parts[2]).toEqual({ type: "text", text: "[A picture stood here (image/png). It could not be made ready for your model, so it was left out.]" });
  } finally {
    await s.close();
  }
});

/**
 * Plays `turn` to its end, the clock moved a second whenever the event loop has turned with nothing
 * left to do: what waits on a timer is reached with no real time spent, and what waits on the files
 * goes on between.
 */
async function onTheClock<T>(clock: { idle(): Promise<void>; advance(ms: number): void }, turn: Promise<T>): Promise<T> {
  let done = false;
  const settled = turn.finally(() => {
    done = true;
  });
  for (let turns = 0; !done && turns < 10_000; turns += 1) {
    await clock.idle();
    if (!done) clock.advance(1_000);
  }
  return settled;
}

test("a picture whose fit does not end within calls.pictureFitSeconds is left out with its line, in a tool's answer and in the host's prompt alike, and the work goes on", async () => {
  // A processor that never answers: as a decode that never ends would.
  const stuck = spyOn(Images.prototype, "processor").mockResolvedValue({ prepare: () => new Promise(() => undefined) });
  try {
    const s = await stage({
      config: "calls:\n  pictureFitSeconds: 2\n",
      files: { ".agents/lead.md": LEAD_FILE.replace(/^tools: \[(.*)\]$/m, "tools: [$1, lamp_photo]") },
      tools: { lamp_photo: { tier: "read", description: "Fixture: a picture of the lamp room.", run: async () => ({ content: [{ type: "text", text: "The lamp room." }, picture(2100, 1)] }) } },
      answers: [{ pieces: [{ call: "lamp_photo", args: {}, id: "p-1" }] }, { pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }],
    });
    try {
      const prompt = [{ role: "user" as const, content: [{ type: "text" as const, text: "Fixture: the stair." }, picture(2100, 1)] }];
      expect((await onTheClock(s.clock, s.turn(request("t1", { lead: "lead", prompt })))).outcome.status).toBe("released");
      const sent = s.model.requests[0]!.messages.find((message) => message.role === "user" && Array.isArray(message.content) && message.content.some((part) => part.type === "text" && part.text === "Fixture: the stair."));
      expect(sent?.role === "user" && Array.isArray(sent.content) ? sent.content.at(-1) : undefined).toEqual({ type: "text", text: "[A picture stood here (image/png). It could not be made ready for your model, so it was left out.]" });
      const read = s.model.requests[1]!.messages.find((message) => message.role === "toolResult")?.content ?? [];
      expect(read).toEqual([
        { type: "text", text: "The lamp room." },
        { type: "text", text: "[The pictures in lamp_photo's answer were fitted to what your model takes: made smaller, converted, or left out where one could not be made ready. Pictures left out: 1.]" },
      ]);
    } finally {
      await s.close();
    }
  } finally {
    stuck.mockRestore();
  }
});

test("a picture of the host's prompt is fitted once in a turn: every agent handed the prompt gets the same bytes from that one fit, and the next turn fits it again", async () => {
  const real = Images.prototype.processor;
  let fits = 0;
  const counting = spyOn(Images.prototype, "processor").mockImplementation(async function (this: Images) {
    const processor = await real.call(this);
    return processor === undefined ? undefined : { prepare: (...args: Parameters<typeof processor.prepare>) => ((fits += 1), processor.prepare(...args)) };
  });
  try {
    const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [write_reply, reply_release]\ngiven: [prompt:*]\nwriter: scribe\n---\nFixture chief: you run the turn.\n";
    const SCRIBE = "---\nname: scribe\ndescription: Fixture writer.\nmodel: default\ntools: []\ngiven: [prompt:*, brief]\n---\nFixture scribe: you write the reply.\n";
    const turn = [{ pieces: [{ call: "write_reply", args: { brief: "Fixture brief: the stair." }, id: "w-1" }] }, { pieces: [{ text: "Wren climbs the stair." }] }, { pieces: [{ call: "reply_release", args: {}, id: "r-1" }] }, { pieces: [{ text: "Done." }] }];
    const s = await stage({ files: { ".agents/chief.md": CHIEF, ".agents/scribe.md": SCRIBE }, answers: [...turn, ...turn] });
    try {
      const prompt = [{ role: "user" as const, content: [{ type: "text" as const, text: "Fixture: the stair." }, picture(2100, 1)] }];
      expect((await s.turn(request("t1", { lead: "chief", prompt }))).outcome.status).toBe("released");
      const pictures = s.model.requests.flatMap((req) => req.messages.flatMap((message) => (message.role === "user" && Array.isArray(message.content) ? message.content.flatMap((part) => (part.type === "image" ? [part.data] : [])) : [])));
      // The lead's three requests and the writer's one, each with the picture.
      expect(pictures).toHaveLength(4);
      expect(new Set(pictures).size).toBe(1);
      expect(fits).toBe(1);
      expect((await s.turn(request("t2", { lead: "chief", prompt, parent: "t1" }))).outcome.status).toBe("released");
      expect(fits).toBe(2);
    } finally {
      await s.close();
    }
  } finally {
    counting.mockRestore();
  }
});

/**
 * Plays one turn whose tool answers with a picture, the harness told the module lies at `place`
 * (inside a folder of its own, made for the case and taken away after it, `RPH_IMAGES_WASM` naming
 * another place meanwhile): what the log said of the module.
 */
async function withModule(place: (root: string) => Promise<string>): Promise<{ place: string; logged: { level: string; message: string; fields?: Record<string, JsonValue> }[] }> {
  const root = await mkdtemp(join(process.env.TMPDIR ?? ".", "rph-module-"));
  const was = process.env.RPH_IMAGES_WASM;
  process.env.RPH_IMAGES_WASM = "./nowhere/pi-images.wasm";
  try {
    const module = await place(root);
    const s = await stage({
      picturesModule: module,
      files: { ".agents/keeper.md": KEEPER },
      tools: { lamp_photo: { tier: "read", description: "Fixture: a picture of the lamp room.", run: async () => ({ content: [{ type: "text", text: "The lamp room." }, picture(2100, 1)] }) } },
      answers: [{ pieces: [{ call: "lamp_photo", args: {}, id: "p-1" }] }, { pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }],
    });
    try {
      expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
      return { place: module, logged: s.logged.filter((line) => /picture/i.test(line.message)) };
    } finally {
      await s.close();
    }
  } finally {
    if (was === undefined) delete process.env.RPH_IMAGES_WASM;
    else process.env.RPH_IMAGES_WASM = was;
    await rm(root, { recursive: true, force: true });
  }
}

const INSTALLED = createRequire(import.meta.url).resolve("@earendil-works/pi-images/pi-images.wasm");

test("a host that ships the harness in one built file says where pi-images' module lies through the harness's options, which stand over RPH_IMAGES_WASM; a path is a path, a # or a ? in it", async () => {
  for (const folder of ["C#", "a?b", "50%25"]) {
    const { place, logged } = await withModule(async (root) => {
      await mkdir(join(root, folder));
      await copyFile(INSTALLED, join(root, folder, "pi-images.wasm"));
      return join(root, folder, "pi-images.wasm");
    });
    expect(logged.map((line) => [line.level, line.message, line.fields?.["at"]])).toEqual([["debug", "The picture processor was found.", place]]);
  }
});

test("an option that names a place holding no module, a missing file or a file that is no module, is said once at warn, naming the place, before the installed package is used", async () => {
  for (const make of [async (root: string) => join(root, "pi-images.wasm"), async (root: string) => (await writeFile(join(root, "pi-images.wasm"), "Fixture: no module."), join(root, "pi-images.wasm"))]) {
    const { place, logged } = await withModule(make);
    expect(logged.map((line) => [line.level, line.message, line.fields?.["at"]])).toEqual([
      ["warn", "The picture processor's module could not be loaded from the place the host gave; the installed package's own is tried.", place],
      ["debug", "The picture processor was found.", INSTALLED],
    ]);
  }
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
