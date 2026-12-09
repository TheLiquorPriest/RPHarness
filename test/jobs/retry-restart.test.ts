// A job's run whose call failed and that RPH stopped inside the wait before its next try (4.85): the
// wait is Pi's durable sleep, kept with the run, so the run taken up after the restart makes its try
// once the wait is over, on the rig's clock, and its outcome is that try's answer. The process is
// killed by itself the moment Pi arms the wait's wake (`RETRY_RESTART_CHILD`). Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { createFolderHost } from "../../src/hosts/folder";
import { createHarness } from "../../src/index";
import { FakeClock, scriptedModel } from "../../src/testing/rig";
import { CHAT, type Stage, stage, USER } from "../harness/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the harbour's ledgers.\nmodel: default\ntools: []\n---\nFixture keeper: you count what you are asked to count.\n";
/** The wait before a try, long enough that no other timer of the run is armed for it. */
const WAIT_MS = 30_000;
const CONFIG = `calls:\n  retryWaitSeconds: ${WAIT_MS / 1000}\ndurable:\n  progressMs: 0\n  persistWithinMs: 0\n`;
const BRIEF = "Fixture brief: count the crates on the quay.";

if (process.env.RETRY_RESTART_CHILD !== undefined) {
  // The process that is killed: its job's first call fails with a busy provider, and it dies as Pi arms the wake of the wait before the next try, which it has kept.
  const dir = process.env.RETRY_RESTART_CHILD;
  const clock = new FakeClock();
  const arm = clock.setTimeout;
  Object.defineProperty(clock, "setTimeout", {
    value: (run: () => void, ms: number) => {
      if (ms === WAIT_MS) process.kill(process.pid, "SIGKILL");
      return arm(run, ms);
    },
  });
  const model = scriptedModel([{ pieces: [], end: { error: "503: Fixture provider is busy (overloaded_error)" } }], { clock });
  const host = await createFolderHost({ dir, user: USER, clock, durable: true });
  const harness = createHarness(host, { models: { agentModel: async () => model.agentModel() }, ids: () => `child-${Math.random()}` });
  await harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "keeper", brief: BRIEF });
  // What falls due without the clock moving runs as it comes; the clock itself never moves, so the wait is never over here.
  for (;;) {
    clock.advance(0);
    await Bun.sleep(5);
  }
} else {
  let open: Stage | undefined;
  afterEach(async () => {
    await open?.close();
    open = undefined;
  });

  test("a job's run stopped inside the wait before a try makes that try after the restart, once the wait is over on the rig's clock, and ends on its answer", async () => {
    const s = (open = await stage({ durable: true, config: CONFIG, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ text: "Fixture: forty crates." }] }] }));
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, RETRY_RESTART_CHILD: s.dir }, stdout: "inherit", stderr: "inherit" });
    await child.exited;
    // The user's first call opens the chat's database, and the job's run is taken up as it stood.
    await s.harness.jobs.list({ user: USER });
    // The run is taken up as the database opens, in real time; each timer it waits on falls due as the rig's clock moves to it.
    const ended = (): boolean => s.trace.of("job").some((record) => !["queued", "running"].includes(record.event.job.state));
    for (let turns = 0; turns < 2_000 && !ended(); turns += 1) {
      await Bun.sleep(2);
      s.clock.next();
    }
    const [job] = (await s.harness.jobs.list({ user: USER })).jobs;
    expect([job?.state, job?.report]).toEqual(["done", "Fixture: forty crates."]);
    // One try after the restart, made when the wait the killed process began was over.
    expect(s.model.requests.map((request) => request.at)).toEqual([WAIT_MS]);
  });
}
