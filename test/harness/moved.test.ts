// A name that moved (`4.01-definitions.md`, section 7), as a turn and the folder host read it: a
// request that names its lead by the old name plays the new definition, and its ref, its records and
// its opening go by the new name; a standing session kept under the old name keeps its own folder,
// and reads and writes what it kept there, under any name its definition bore; the host reads a
// window by the old name; and the host's table, `host/moved.json`, stops nothing where it cannot be
// read, and is read again only when it changed. The host's table of names, the definitions and every
// word here are invented.
import { afterEach, expect, test } from "bun:test";
import { mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FilesPort } from "../../src/contract";
import { CHARACTER, CHAT, request, type Stage, stage, textOf, USER } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CAPTAIN = "---\nname: captain\ndescription: Fixture lead.\nmodel: default\ntools: []\ngiven: [prompt:*]\n---\nFixture captain: you run the turn.\n";
const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say, window]\ngiven: [prompt:*]\n---\nFixture chief: you run the turn.\n";
const KEEPER = (name: string): string => `---\nname: ${name}\ndescription: Fixture keeper of the lamp.\nmodel: default\nstanding: true\ntools: [file_read, file_write]\n---\nFixture keeper: you keep the lamp.\n`;

/** The text a tool call's answer came back with. */
function answered(s: Stage, id: string): string {
  return (s.trace.of("tool_ended").find((record) => record.event.callId === id)?.event.result.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** The host's table of names that moved, as the folder host keeps it. */
async function moves(s: Stage, table: object): Promise<void> {
  await writeFile(join(s.dir, "host", "moved.json"), JSON.stringify(table), "utf8");
}

test("a turn's request that names its lead by a name that moved plays the new definition: its ref, its records and its opening go by the new name", async () => {
  const moved = (files: FilesPort): FilesPort => ({ ...files, moved: async () => ({ definitions: { chief: "captain" } }) });
  const s = (open = await stage({ files: { ".agents/captain.md": CAPTAIN }, filesPort: moved, answers: [{ pieces: [{ text: "<reply>Fixture reply: the night is calm.</reply>" }] }] }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released", reply: "Fixture reply: the night is calm." });
  const started = s.trace.of("run_started");
  expect(started.map((record) => [record.agent?.definition, record.agent?.key, record.event.lead])).toEqual([["captain", "captain", "captain"]]);
  expect(s.trace.of("run_ended").map((record) => record.agent?.definition)).toEqual(["captain"]);
  // Its opening is the new definition's, made from its file.
  expect((s.model.requests[0]?.messages ?? []).map((message) => textOf(message)).join("\n")).toContain("Fixture captain: you run the turn.");
});

test("a session kept under a name that moved keeps its own folder: what it kept under the old name it reads and writes there after the move; once a folder stands under the new name, that one is its own", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/keeper.md": KEEPER("keeper") },
    answers: [
      { pieces: [{ call: "say", args: { to: "@keeper", text: "Fixture words: note the oil.", wait: true }, id: "s-1" }] },
      { pieces: [{ call: "file_write", args: { path: "workspace/agents/keeper/notes.md", op: "write", text: "Fixture notes: the lamp needs oil." }, id: "w-1" }] },
      { pieces: [{ text: "Noted." }] },
      { pieces: [{ text: "<reply>Fixture reply: the keeper takes note.</reply>" }] },
      { pieces: [{ call: "file_read", args: { path: "workspace/agents/keeper/notes.md" }, id: "r-1" }, { call: "file_write", args: { path: "workspace/agents/keeper/notes.md", op: "write", text: "Fixture notes: the lamp is filled." }, id: "w-2" }] },
      { pieces: [{ text: "The lamp is filled." }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });
  // The name moves: the host's table says so, and the definition is kept under the new name.
  await moves(s, { definitions: { keeper: "warden" } });
  await rm(join(s.dir, "files", ".agents", "keeper.md"));
  await writeFile(join(s.dir, "files", ".agents", "warden.md"), KEEPER("warden"), "utf8");

  const ended = s.trace.of("run_ended").length;
  expect(await s.harness.live.tell(USER, CHAT, "@warden", "Fixture words: fill the lamp.")).toBe("woken");
  await s.trace.seen(() => s.trace.of("run_ended").length === ended + 1);
  // It went on under its kept key as the new definition; what it kept it read, and it wrote there again.
  expect(s.trace.of("stretch_began").map((record) => [record.agent?.key, record.agent?.definition])).toEqual([
    ["keeper", "keeper"],
    ["keeper", "warden"],
  ]);
  expect(answered(s, "r-1")).toContain("Fixture notes: the lamp needs oil.");
  const kept = join(s.dir, "files", "chats", CHARACTER, CHAT, "workspace", "agents");
  expect(await readFile(join(kept, "keeper", "notes.md"), "utf8")).toBe("Fixture notes: the lamp is filled.");
  // The host gives the folder kept under the old name as its own, until one stands under the new name.
  const scope = { user: USER, chat: CHAT, session: "s1", turn: "t1" };
  const agent = { id: "keeper-1", definition: "warden", key: "keeper" };
  expect((await s.env.files.places(scope, agent)).own).toBe("workspace/agents/keeper/");
  await mkdir(join(kept, "warden"), { recursive: true });
  expect((await s.env.files.places(scope, agent)).own).toBe("workspace/agents/warden/");
});

test("the host reads a window by a name that moved: the new one is found", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF },
    answers: [{ pieces: [{ call: "window", args: { make: { name: "campfire", life: "scene", parts: [{ name: "fire", text: "Fixture: the fire is low." }] } }, id: "m-1" }] }, { pieces: [{ text: "<reply>Fixture reply: the fire is lit.</reply>" }] }],
  }));
  await moves(s, { windows: { campfire: "hearth" } });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });
  const scope = { user: USER, chat: CHAT, session: "s1", turn: "t1" };
  const read = await s.harness.windows.read(scope, "campfire");
  expect([read?.name, read?.parts.map((part) => part.versions.at(-1)?.text)]).toEqual(["hearth", ["Fixture: the fire is low."]]);
});

test("an agent whose name moved twice keeps its own folder kept under a name it bore, the last it bore first, until one stands under its name", async () => {
  const s = (open = await stage({ answers: [] }));
  await moves(s, { definitions: { keeper: "warden", warden: "beacon" } });
  const kept = join(s.dir, "files", "chats", CHARACTER, CHAT, "workspace", "agents");
  const scope = { user: USER, chat: CHAT, session: "s1", turn: "t1" };
  const agent = { id: "beacon-1", definition: "beacon", key: "keeper" };
  await mkdir(join(kept, "keeper"), { recursive: true });
  expect((await s.env.files.places(scope, agent)).own).toBe("workspace/agents/keeper/");
  await mkdir(join(kept, "warden"), { recursive: true });
  expect((await s.env.files.places(scope, agent)).own).toBe("workspace/agents/warden/");
  await mkdir(join(kept, "beacon"), { recursive: true });
  expect((await s.env.files.places(scope, agent)).own).toBe("workspace/agents/beacon/");
});

test("a host/moved.json that cannot be read as the table stops nothing: a turn runs and writes, and the host's log says it once", async () => {
  const SCRIBE = "---\nname: scribe\ndescription: Fixture lead.\nmodel: default\ntools: [file_write]\n---\nFixture scribe: you keep the log.\n";
  const s = (open = await stage({
    files: { ".agents/scribe.md": SCRIBE },
    answers: [{ pieces: [{ call: "file_write", args: { path: "persistent-workspace/log.md", op: "write", text: "Fixture log: the tide turned." }, id: "w-1" }] }, { pieces: [{ text: "<reply>Fixture reply: noted.</reply>" }] }],
  }));
  const file = join(s.dir, "host", "moved.json");
  await writeFile(file, "{ the table is torn", "utf8");
  expect((await s.turn(request("t1", { lead: "scribe" }))).outcome).toMatchObject({ status: "released", reply: "Fixture reply: noted." });
  expect(await readFile(join(s.dir, "files", "chats", CHARACTER, CHAT, "persistent-workspace", "log.md"), "utf8")).toBe("Fixture log: the tide turned.");
  const said = s.logged.filter((line) => line.fields?.["file"] === file);
  expect(said.map((line) => [line.level, line.message.startsWith(`${file} is not JSON`)])).toEqual([["warn", true]]);
});

test("the folder host reads host/moved.json again only when its size or its time changed, and sees a change at the next ask", async () => {
  const s = (open = await stage({ answers: [] }));
  const file = join(s.dir, "host", "moved.json");
  const scope = { user: USER, chat: CHAT, session: "s1", turn: "t1" };
  const then = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
  await writeFile(file, JSON.stringify({ definitions: { keeper: "warden" } }), "utf8");
  await utimes(file, then, then);
  expect(await s.env.files.moved?.(scope)).toEqual({ definitions: { keeper: "warden" } });
  // Another table of the same size, its time put back: what was read stands.
  await writeFile(file, JSON.stringify({ definitions: { keeper: "beacon" } }), "utf8");
  await utimes(file, then, then);
  expect(await s.env.files.moved?.(scope)).toEqual({ definitions: { keeper: "warden" } });
  // Its time changed: it is read again.
  const later = new Date(then.getTime() + 2000);
  await utimes(file, later, later);
  expect(await s.env.files.moved?.(scope)).toEqual({ definitions: { keeper: "beacon" } });
});
