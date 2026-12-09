// The warm reads of agents that send under one session (series 1.2's plan, its sections 5.1 and
// 7.3): a fork sends under its caller's session, so that the two share the provider's cache. Each
// agent has the read of its own last request: a fork's request does not let go of its caller's,
// whose own next call still reads what its last request left; an agent's own next request lets go
// of its own; and a session's end lets go of them all. Every value is invented.
import { expect, test } from "bun:test";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { LayerEvent } from "../../src/model/source";
import { type Warmable, Warmer } from "../../src/model/warm";

/** A clock whose timers run when it is moved on. */
function clock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    setTimeout: (run: () => void, ms: number): unknown => {
      timers.set(next, { at: now + ms, run });
      return next++;
    },
    clearTimeout: (handle: unknown): void => {
      timers.delete(handle as number);
    },
    advance(ms: number): void {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.run();
        }
      }
    },
  };
}

const MODEL = { id: "claude-sonnet-4-5", api: "anthropic-messages", provider: "anthropic" } as Model<Api>;
const ANSWER = { role: "assistant", content: [], stopReason: "stop", usage: { input: 3, cacheRead: 900, cacheWrite: 0, output: 1, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as unknown as AssistantMessage;
const MINUTES = 60_000;

/** Lets what fell due run to its end: every promise it chains settles before the next turn of the event loop. */
const drained = (): Promise<void> => new Promise((done) => setImmediate(done));

/** A request of `by` under the session, due a read four minutes on while `working` says so; `read` counts the reads made of it. */
function sentBy(by: string, working: () => boolean, made: string[], heard: LayerEvent[]): Warmable {
  return {
    session: "user/session-a",
    by,
    soonest: 5 * MINUTES,
    margin: 1 * MINUTES,
    model: MODEL,
    priced: false,
    options: { cacheRetention: "short", sessionId: "user/session-a" },
    read: async () => {
      made.push(by);
      return ANSWER;
    },
    working,
    when: async () => "always",
    size: () => ({ tokens: 0, counted: "estimated" }),
    heard: (event) => heard.push(event),
  };
}

test("a fork's request under its caller's session leaves the caller's warm read due: the caller, still waiting, is read when its own request's time comes", async () => {
  const c = clock();
  const warmer = new Warmer({ ...c, warn: () => undefined });
  const made: string[] = [];
  const heard: LayerEvent[] = [];
  let forkWorks = true;
  warmer.sent(sentBy("chief", () => true, made, heard));
  c.advance(2_000);
  warmer.sent(sentBy("chief-1", () => forkWorks, made, heard));
  // The fork ends half a minute in; its caller waits on another piece.
  c.advance(28_000);
  forkWorks = false;
  c.advance(4 * MINUTES);
  await drained();
  // The caller's read was made at its own time; the fork, its work over, is read no more.
  expect(made).toEqual(["chief"]);
});

test("an agent's own next request lets go of the read due for the one before it, and the session's end lets go of every read due under it", async () => {
  const c = clock();
  const warmer = new Warmer({ ...c, warn: () => undefined });
  const made: string[] = [];
  const heard: LayerEvent[] = [];
  warmer.sent(sentBy("chief", () => true, made, heard));
  c.advance(3 * MINUTES);
  // Its next request: the read of the first is let go, and one is due four minutes after this.
  warmer.sent(sentBy("chief", () => true, made, heard));
  c.advance(2 * MINUTES);
  await drained();
  expect(made).toEqual([]);
  c.advance(2 * MINUTES);
  await drained();
  expect(made).toEqual(["chief"]);

  // Two agents under the session, each with a read due; the session ends, and neither is made.
  warmer.sent(sentBy("chief", () => true, made, heard));
  warmer.sent(sentBy("chief-1", () => true, made, heard));
  warmer.ended("user/session-a");
  c.advance(10 * MINUTES);
  await drained();
  expect(made).toEqual(["chief"]);
});

test("a read whose settings cannot be read as it falls due is not made, said once in the log with the failure's words, and leaves nothing unhandled: the agent's next read, its settings readable again, is made", async () => {
  const c = clock();
  const logged: { message: string; fields?: Record<string, unknown> }[] = [];
  const warmer = new Warmer({ ...c, warn: (message, fields) => void logged.push({ message, ...(fields !== undefined ? { fields } : {}) }) });
  const unhandled: unknown[] = [];
  const caught = (reason: unknown): void => void unhandled.push(reason);
  process.on("unhandledRejection", caught);
  try {
    const made: string[] = [];
    const heard: LayerEvent[] = [];
    const unreadable: Warmable = { ...sentBy("chief", () => true, made, heard), when: () => Promise.reject(new Error("Fixture: the config file could not be read.")) };
    warmer.sent(unreadable);
    c.advance(4 * MINUTES);
    await drained();
    warmer.sent(sentBy("chief", () => true, made, heard));
    c.advance(4 * MINUTES);
    await drained();
    expect({ made, logged, unhandled }).toEqual({ made: ["chief"], logged: [{ message: "The settings could not be read as a warm read fell due, so the read was not made.", fields: { error: "Fixture: the config file could not be read." } }], unhandled: [] });
  } finally {
    process.off("unhandledRejection", caught);
  }
});
