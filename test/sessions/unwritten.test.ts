// Compaction entries live in Pi Durable (4.90), never in `.jsonl` session files: even when a
// host rejects `.jsonl` writes, compaction and every subsequent turn succeed, zero `.jsonl` files
// are written, and a restarted harness carries the summary and every turn after it from Pi's record.
import { afterEach, expect, test } from "bun:test";
import type { FilesPort } from "../../src/contract";
import { type Stage, stage } from "../harness/support";
import { carried, FILE, inOrder, play, played, S1, said, turn } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

test("compaction persists in Pi Durable with zero `.jsonl` writes and survives a restart even when `.jsonl` writes throw", async () => {
  let jsonlAttempts = 0;
  const filesPort = (inner: FilesPort): FilesPort => ({
    layers: (scope) => inner.layers(scope),
    readBytes: (scope, path, span) => inner.readBytes(scope, path, span),
    places: (scope) => inner.places(scope),
    find: (scope, query) => inner.find(scope, query),
    read: (scope, path, range) => inner.read(scope, path, range),
    write: async (scope, path, change, by) => {
      if (path === FILE) {
        jsonlAttempts += 1;
        throw new Error("Fixture: the disk is full.");
      }
      return inner.write(scope, path, change, by);
    },
  });
  const s = (open = await stage({
    filesPort,
    config: "compaction:\n  keepTurns: 2\n",
    answers: [played(1), played(2), played(3), said("Fixture summary: the tide was checked."), played(4), played(5), played(6)],
  }));
  const sessions = s.harness.sessions!;
  await play(s, ["t1", "t2", "t3"]);
  await sessions.compact(S1);
  const four = await s.turn(turn("t4", { parent: "t3" }));
  expect(four.outcome).toMatchObject({ status: "released", reply: "Reply 4." });
  expect(jsonlAttempts).toBe(0);

  await play(s, ["t5"], "t4");
  const five = carried(s.model.requests[5]!);
  expect(inOrder(five, ["Fixture summary: the tide was checked.", "Intent 2.", "Intent 3.", "Intent 4."])).toBe(true);
  expect(five).not.toContain("Intent 1.");
  expect(await sessions.get(S1)).toMatchObject({ turns: 5 });
  expect((await sessions.compactions(S1)).map((c) => c.turn)).toEqual(["t4"]);

  // A restarted harness reads the compaction and turns from Pi's chat database, with zero `.jsonl` written.
  await s.restart(true);
  await play(s, ["t6"], "t5");
  expect(inOrder(carried(s.model.requests[6]!), ["Fixture summary: the tide was checked.", "Intent 2.", "Intent 3.", "Intent 4.", "Intent 5."])).toBe(true);
  expect((await s.env.files.read(S1, FILE)).status).toBe("missing");
  expect(jsonlAttempts).toBe(0);
});
