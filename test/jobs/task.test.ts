// Work over a list in a job (series 1.2's plan, its section 7.5): a job's agent holds `task` and
// splits its list among three pieces, one batch each. Each piece's first request holds its own batch
// and none of the others', so what one batch read does not ride on the next; the notes file the
// pieces share is in the job's own session folder, where the host lets a scope of no turn write its
// session's scratch/. On a host that gives no such place, the pieces work each alone, the answer says
// so, and no notes file is named or written. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { FilesPort } from "../../src/contract";
import type { Answer, RecordedRequest } from "../../src/testing/rig";
import { CHAT, type Stage, stage, textOf, USER } from "../harness/support";
import { jobOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const INDEXER = "---\nname: indexer\ndescription: Fixture indexer of the harbour's ledger.\nmodel: default\ntools: [task, file_write]\n---\nFixture indexer: you index what you are given.\n";
const ENTRIES = ["the north light", "the south light", "the harbour chain", "the boom", "the gull ledge", "the lamp gallery"];
const BATCHES = [ENTRIES.slice(0, 2), ENTRIES.slice(2, 4), ENTRIES.slice(4, 6)];
const LIST = `Index every entry of the harbour's ledger: ${ENTRIES.join("; ")}.`;
const SHARED = "For each entry, write its subject in one line.";
const CALL = "t-list";

/** The texts of a request's messages from the user's side: a piece's brief, or the job's. */
function briefOf(request: RecordedRequest): string {
  return request.messages
    .filter((message) => message.role === "user")
    .map(textOf)
    .join("\n");
}

/** The batch a request is a piece of, counted from 1; 0 for the job's own agent. */
function batchOf(request: RecordedRequest): number {
  return BATCHES.findIndex((_, at) => briefOf(request).includes(`Batch ${at + 1}:`)) + 1;
}

/** The model's answers, by whose call it is: the job's agent splits the list; each piece adds a line to the notes file where its brief names one, then answers. */
function routed(count: number): Answer[] {
  const route: Answer = (request) => {
    const answered = request.messages.some((message) => message.role === "toolResult");
    const batch = batchOf(request);
    if (batch === 0) {
      if (answered) return { pieces: [{ text: "The ledger is indexed, three batches." }] };
      return { pieces: [{ call: "task", args: { shared: SHARED, together: true, pieces: BATCHES.map((entries, at) => ({ brief: `Batch ${at + 1}: ${entries.join("; ")}.`, name: `batch ${at + 1}` })) }, id: CALL }] };
    }
    const notes = /keep their notes in (\S+)\. It holds/.exec(briefOf(request))?.[1];
    if (answered || notes === undefined) return { pieces: [{ text: `Batch ${batch} indexed.` }] };
    return { pieces: [{ call: "file_write", args: { path: notes, op: "append", text: `Batch ${batch} is indexed.\n` }, id: `w-${batch}` }] };
  };
  return Array.from({ length: count }, () => route);
}

/** Starts the job over the list in the chat, tied to no turn, and waits for it to end: the job, and what the stage saw. */
async function listJob(s: Stage): Promise<{ session: string; answer: string }> {
  const job = jobOf(await s.harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "indexer", brief: LIST }));
  expect(job.scope.turn).toBeUndefined();
  await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
  const result = s.trace.of("tool_ended").find((record) => record.event.callId === CALL)?.event.result;
  return { session: job.scope.session, answer: result === undefined ? "" : textOf(result) };
}

test("a job's agent splits its list into three pieces: each piece's first request holds its own batch and none of the others', and the notes file they share is in the job's session folder", async () => {
  const s = (open = await stage({ files: { ".agents/indexer.md": INDEXER }, answers: routed(8) }));

  const { session, answer } = await listJob(s);

  expect(answer).toContain("3 of 3 pieces were started");
  // Each piece's first request: its own batch, what every batch is told, and nothing of the other batches or the job's whole list.
  for (const [at, entries] of BATCHES.entries()) {
    const first = s.model.requests.find((request) => batchOf(request) === at + 1)!;
    const sent = first.messages.map(textOf).join("\n");
    for (const entry of entries) expect(sent).toContain(entry);
    expect(sent).toContain(SHARED);
    for (const other of ENTRIES.filter((entry) => !entries.includes(entry))) expect(sent).not.toContain(other);
    expect(sent).not.toContain(LIST);
    // A piece of a job's work is told what it works on: a job, and no turn of the roleplay.
    expect(briefOf(first).startsWith("You are working on a job, for the agent that started you.")).toBe(true);
    expect(sent).not.toContain("one turn of a roleplay");
  }
  // The notes file is in the job's own session folder, and each piece wrote its line in it.
  const notes = `sessions/${session}/scratch/task-${CALL}-notes.md`;
  for (const at of [1, 2, 3]) expect(briefOf(s.model.requests.find((request) => batchOf(request) === at)!)).toContain(`keep their notes in ${notes}.`);
  const read = await s.env.files.read({ user: USER, chat: CHAT, session }, notes);
  if (read.status !== "read") throw new Error(`The notes file is not there: ${read.status}`);
  expect(read.text.split("\n").filter((line) => line !== "").sort()).toEqual(["Batch 1 is indexed.", "Batch 2 is indexed.", "Batch 3 is indexed."]);
  expect(answer).not.toContain("No notes file was shared");
});

test("on a host that gives a scope of no turn no folder of its session to write in, the pieces work each alone: the answer says so, and no notes file is named or written", async () => {
  /** The stage's files as a host that gives such a scope its notes alone. */
  const notesAlone = (inner: FilesPort): FilesPort => ({
    layers: (scope) => inner.layers(scope),
    readBytes: (scope, path, span) => inner.readBytes(scope, path, span),
    places: async (scope) => {
      const places = await inner.places(scope);
      return { ...places, writable: places.writable.filter((folder) => folder !== `${places.session}scratch/`) };
    },
    find: (scope, query) => inner.find(scope, query),
    read: (scope, path, range) => inner.read(scope, path, range),
    write: (scope, path, op, by) => inner.write(scope, path, op, by),
  });
  const s = (open = await stage({ files: { ".agents/indexer.md": INDEXER }, answers: routed(5), filesPort: notesAlone }));

  const { session, answer } = await listJob(s);

  expect(answer).toContain("3 of 3 pieces were started; each came back as follows.\n\nNo notes file was shared: this work has no folder that all its pieces may write in, so each piece worked alone.");
  for (const at of [1, 2, 3]) expect(briefOf(s.model.requests.find((request) => batchOf(request) === at)!)).not.toContain("## Notes you share");
  const found = await s.env.files.find({ user: USER, chat: CHAT, session }, { by: "glob", pattern: "**/*", path: `sessions/${session}/scratch/` });
  expect(found.status === "refused" ? [] : found.hits).toEqual([]);
});
