// A name that moved (`4.01-definitions.md`, section 7), as a turn reads it: a request that names its
// lead by the old name plays the new definition, and its ref, its records and its opening go by the
// new name. The host's table of names, the definitions and every word here are invented.
import { afterEach, expect, test } from "bun:test";
import type { FilesPort } from "../../src/contract";
import { request, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CAPTAIN = "---\nname: captain\ndescription: Fixture lead.\nmodel: default\ntools: []\ngiven: [prompt:*]\n---\nFixture captain: you run the turn.\n";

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
