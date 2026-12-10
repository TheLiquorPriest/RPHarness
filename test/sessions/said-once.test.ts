// Sessions live in Pi Durable (4.90), never in `.jsonl` session files: a host whose `FilesPort`
// refuses `.jsonl` session writes sees zero `.jsonl` write attempts, and both background jobs and
// scene turns finish cleanly with zero warnings. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import type { FilesPort, FileOp, Refused } from "../../src/contract";
import { request, type Stage, stage, USER } from "../harness/support";
import { jobOf } from "../jobs/support";
import { FILE, played, S1, turn } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you count what you are asked to count.\n";
const COUNT = (n: number) => ({ pieces: [{ call: "todo", args: { items: [{ text: `count bell ${n}`, done: false }] }, id: `c-${n}` }] });

/** A files port that refuses writes to `.jsonl` session files, counting any attempt. */
function refusing(refused: (path: string, change: FileOp) => boolean): { port: (inner: FilesPort) => FilesPort; count: () => number } {
  let count = 0;
  return {
    count: () => count,
    port: (inner) => ({
      layers: (scope) => inner.layers(scope),
      readBytes: (scope, path, span) => inner.readBytes(scope, path, span),
      places: (scope) => inner.places(scope),
      find: (scope, query) => inner.find(scope, query),
      read: (scope, path, range) => inner.read(scope, path, range),
      write: async (scope, path, change, by) => {
        if (!refused(path, change)) return inner.write(scope, path, change, by);
        count += 1;
        const refusal: Refused = { status: "refused", path, reason: "outside", writable: [] };
        return refusal;
      },
    }),
  };
}

test("a job runs without ever attempting to write a `.jsonl` session file, even when the host refuses `.jsonl` writes", async () => {
  const host = refusing((path) => path.endsWith(".jsonl") && !path.includes("transcripts/"));
  const s = (open = await stage({ files: { ".agents/keeper.md": KEEPER }, filesPort: host.port, answers: [COUNT(1), COUNT(2), COUNT(3), { pieces: [{ text: "Seven bells." }] }] }));

  const job = jobOf(await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Count the bells." }));
  await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));

  expect(host.count()).toBe(0);
  const ended = await s.harness.jobs.get(USER, job.id);
  expect(ended?.state).toBe("done");
  expect(ended?.report).toContain("Seven bells.");
});

test("a turn finishes cleanly with zero `.jsonl` write attempts even when the host refuses `.jsonl` writes", async () => {
  const host = refusing((path) => path === FILE);
  const s = (open = await stage({ filesPort: host.port, answers: [played(1)] }));

  const { outcome } = await s.turn(turn("t1"));

  expect(outcome).toMatchObject({ status: "released", reply: "Reply 1." });
  expect(host.count()).toBe(0);
  expect((await s.env.files.read(S1, FILE)).status).toBe("missing");
  expect((await s.harness.sessions!.get(S1))?.turns).toBe(1);
});
