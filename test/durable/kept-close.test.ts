// A kept helper (`keep: true`) of a standing session's stretch lives under a task of its own on the
// session's seat, held for the session's next stretch. When the harness closes before one comes, its
// hold ends at the seat's close, as a kept helper of the lead's ends with its turn: none is left
// pending in the database for its next open to end. Every text is invented.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import type { RecordedRequest } from "../../src/testing/rig";
import { request, stage } from "../harness/support";
import { whose } from "../standing/support";

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture ruler of tables.\nmodel: default\nstanding: true\ntools: [task]\n---\nFixture GM: rule on what you are asked.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture reader of tables.\nmodel: default\ntools: []\n---\nFixture scribe: read what you are handed.\n";

/** Each `rph.kept` task of a database, by its status, read once nothing holds it. */
function keptHolds(file: string): string[] {
  const db = new Database(file);
  try {
    return (db.query("SELECT kind, status FROM tasks").all() as { kind: string; status: string }[]).filter((task) => task.kind === "rph.kept").map((task) => task.status);
  } finally {
    db.close();
  }
}

test("a stretch's kept helper's hold ends when the harness closes, as a lead's kept helper's ends with its turn", async () => {
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/scribe.md": SCRIBE },
    answers: Array(12).fill((r: RecordedRequest) => {
      const system = whose(r);
      const last = r.messages.at(-1)?.role;
      if (system.includes("Fixture scribe")) return { pieces: [{ text: "Fixture helper: the table is set." }] };
      if (system.includes("Fixture GM")) return last === "toolResult" ? { pieces: [{ text: "Fixture ruling: done." }] } : { pieces: [{ call: "task", args: { agent: "scribe", pieces: [{ brief: "Fixture brief: read the table.", keep: true }] } }] };
      if (last === "toolResult") return { pieces: [{ text: "<reply>Fixture reply.</reply>" }] };
      return { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: rule on the table.", wait: true } }] };
    }),
  });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  // The harness made again over the same host: the first one's seats are closed, its databases let go.
  await s.restart(false);
  const [file] = [...new Bun.Glob("**/st-gm/rph.sqlite").scanSync({ cwd: s.dir, absolute: true })];
  expect(file).toBeDefined();
  const holds = keptHolds(file!);
  expect(holds.length).toBeGreaterThan(0);
  expect(holds.filter((status) => status !== "terminal")).toEqual([]);
});
