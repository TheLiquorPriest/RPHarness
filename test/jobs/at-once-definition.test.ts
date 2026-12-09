// Jobs at once by definition (release 1.2.2's design, section 7): `jobs.atOnce` in an agent's own
// `config.yml` counts the jobs whose first agent is of that definition; one past it waits for a place, nothing is
// refused, and it takes its place once one of them ends; a job of another definition goes past it;
// and `jobs.atOnce` still counts every job. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import type { JobView } from "../../src/contract";
import { type Answer, gate, type Reply } from "../../src/testing/rig";
import { request, type Stage, stage, textOf } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: []\n---\nFixture keeper: you count what you are asked to count.\n";
const TALLIER = "---\nname: tallier\ndescription: Fixture tallier of the quay.\nmodel: default\ntools: []\n---\nFixture tallier: you tally what you are asked to.\n";
const FILES = { ".agents/keeper.md": KEEPER, ".agents/tallier.md": TALLIER };
const BELLS = "Fixture brief: count the bells.";
const LAMPS = "Fixture brief: count the lamps.";
const BOATS = "Fixture brief: tally the boats.";

/** Every call's answer, by the brief in what it was sent. */
function byBrief(answers: Record<string, Reply>): Answer[] {
  const route: Answer = (req) => {
    const sent = req.messages.filter((message) => message.role === "user").map(textOf).join("\n");
    const brief = Object.keys(answers).find((one) => sent.includes(one));
    if (brief === undefined) throw new Error("The fixture has no answer for this call.");
    return answers[brief]!;
  };
  return Object.keys(answers).map(() => route);
}

/** Each job's states as the host was told them, in order, by its brief. */
function states(s: Stage): string[] {
  return s.told.flatMap((told) => (told.kind === "job" ? [`${(told.payload as JobView).brief}: ${(told.payload as JobView).state}`] : []));
}

async function started(s: Stage, agent: string, brief: string): Promise<JobView> {
  const job = await s.harness.jobs.start(request("t1").scope, { agent, brief });
  if ("refused" in job) throw new Error(`The job was refused: ${job.refused}`);
  return job;
}

function ended(s: Stage, count: number): Promise<void> {
  return s.trace.seen(() => s.trace.of("job").filter((record) => record.event.job.state === "done").length >= count);
}

test("past its definition's count at once a job waits for a place and takes it when one ends; a job of another definition goes past it", async () => {
  const held = gate();
  const s = (open = await stage({
    config: "jobs:\n  atOnce: 5\n",
    files: { ...FILES, ".agents/keeper/config.yml": "jobs:\n  atOnce: 1\n" },
    answers: byBrief({ [BELLS]: { pieces: [{ hold: held }, { text: "Seven bells." }] }, [LAMPS]: { pieces: [{ text: "Twelve lamps." }] }, [BOATS]: { pieces: [{ text: "Three boats." }] } }),
  }));

  expect((await started(s, "keeper", BELLS)).state).toBe("running");
  expect((await started(s, "keeper", LAMPS)).state).toBe("queued");
  expect((await started(s, "tallier", BOATS)).state).toBe("running");
  await ended(s, 1);
  // The tallier ran and ended while the second keeper's job still waited.
  expect(states(s).filter((line) => !line.startsWith(BELLS))).toEqual([`${LAMPS}: queued`, `${BOATS}: queued`, `${BOATS}: running`, `${BOATS}: done`]);

  held.open();
  await ended(s, 3);
  expect(states(s).filter((line) => line.startsWith(LAMPS))).toEqual([`${LAMPS}: queued`, `${LAMPS}: running`, `${LAMPS}: done`]);
});

test("jobs at once still counts every job, whatever its definition's own count", async () => {
  const held = gate();
  const s = (open = await stage({
    config: "jobs:\n  atOnce: 1\n",
    files: { ...FILES, ".agents/keeper/config.yml": "jobs:\n  atOnce: 3\n" },
    answers: byBrief({ [BELLS]: { pieces: [{ hold: held }, { text: "Seven bells." }] }, [LAMPS]: { pieces: [{ text: "Twelve lamps." }] } }),
  }));

  expect((await started(s, "keeper", BELLS)).state).toBe("running");
  expect((await started(s, "keeper", LAMPS)).state).toBe("queued");
  held.open();
  await ended(s, 2);
  expect(states(s).filter((line) => line.startsWith(LAMPS))).toEqual([`${LAMPS}: queued`, `${LAMPS}: running`, `${LAMPS}: done`]);
});
