// A piece of a standing session's work that fails before its input is laid (the patch's design,
// 4.44's rulings): where its own run cannot be made (the host's tool list cannot be read) it fails as
// a piece does, its cause on its record, a say that waits on it answered, its words back in the
// session's inbox and woken once more; and the session goes on to the next words. A piece a say that
// did not wait woke fails so too when its agent cannot be made, and its words wait in its inbox. What
// a waiter is told of a piece that failed is the line for a piece whose work failed, and nothing of
// the failure's cause, which its record keeps. Every name and text is invented.
import { expect, test } from "bun:test";
import type { Environment } from "../../src/contract";
import type { Answer, RecordedRequest, Reply } from "../../src/testing/rig";
import { CHAT, request, type Stage, stage, USER } from "../harness/support";
import { all, ended, whose } from "./support";

function chief(tools: string): string {
  return `---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [${tools}]\n---\nFixture chief: you run the turn.\n`;
}

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\nstanding: true\ntools: []\n---\nFixture keeper: you keep your post.\n";
const NAMES = ["keeper", "chief"] as const;
type Name = (typeof NAMES)[number];
const GONE = "Fixture: the tool list is gone.";

const say = (text: string, wait: boolean): Reply => ({ pieces: [{ call: "say", args: { to: "@keeper", text, wait }, id: "s-1" }] });
const reply = (text: string): Reply => ({ pieces: [{ text: `<reply>${text}</reply>` }] });

/** Each fixture's answers in turn, by the words its definition opens with: the stage's model asked in any order. */
function by(scripts: Partial<Record<Name, Answer[]>>, asked: RecordedRequest[] = []): Answer[] {
  const next: Partial<Record<Name, number>> = {};
  const answer: Answer = (r) => {
    asked.push(r);
    const name = whom(r);
    const at = next[name] ?? 0;
    next[name] = at + 1;
    const script = scripts[name]?.[at];
    if (script === undefined) throw new Error(`Fixture ${name} was asked more than its script holds.`);
    return typeof script === "function" ? script(r) : script;
  };
  return Array(64).fill(answer);
}

function whom(r: RecordedRequest): Name {
  const system = whose(r);
  return NAMES.find((name) => system.includes(`Fixture ${name}:`)) ?? "chief";
}

/** A host whose tool list cannot be read while `broken.on` holds: the turn's own was read before. */
function brokenTools(broken: { on: boolean }): (env: Environment) => Environment {
  return (env) => ({
    ...env,
    tools: {
      all: async (scope) => {
        if (broken.on) throw new Error(GONE);
        return env.tools.all(scope);
      },
      ...(env.tools.known !== undefined ? { known: () => env.tools.known!() } : {}),
    },
  });
}

/** How long, in real time, the keeper's pieces are given to end: a piece's end writes its records, which takes time no turn of the event loop counts. */
const ENDED_MS = 5_000;

/** Waits until the turn's stretches of the keeper are `n`, each ended; gives each one's status and error. Fails, naming what it read, when they are not so within `ENDED_MS`. */
async function stretches(s: Stage, n: number): Promise<[string, string | undefined][]> {
  const until = performance.now() + ENDED_MS;
  for (;;) {
    await s.clock.idle();
    const now = (await s.harness.sessions.stretches(USER, CHAT, "t1")).map((one): [string, string | undefined] => [one.status, one.error]);
    if (now.length >= n && now.every(([status]) => status !== "working")) return now;
    if (performance.now() > until) throw new Error(`The keeper's pieces under t1 were not ${n}, each ended, within ${ENDED_MS} ms: they read ${JSON.stringify(now)}.`);
    // A real millisecond, not the rig's clock: what is left is the store's own writing, which no fake time moves on.
    await Bun.sleep(1);
  }
}

for (const wait of [true, false]) {
  test(`a piece whose run cannot be made, woken by a say that ${wait ? "waits" : "does not wait"}, fails as a piece: its cause on its record, its words back in the inbox and woken once more, and the session takes the next words`, async () => {
    const broken = { on: false };
    const asked: RecordedRequest[] = [];
    const s = await stage({
      durable: true,
      files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": KEEPER },
      around: brokenTools(broken),
      answers: by(
        {
          // The turn's own tool list was read before its lead's first call; each piece's run reads its own after.
          chief: [
            () => {
              broken.on = true;
              return say("Fixture words: trim the lamp.", wait);
            },
            reply("Fixture reply: the night is calm."),
          ],
          keeper: [{ pieces: [{ text: "Fixture keeper: both are done." }] }],
        },
        asked,
      ),
    });

    expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });

    expect(await stretches(s, 2)).toEqual([
      ["failed", GONE],
      ["failed", GONE],
    ]);
    expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ key: "keeper", state: "idle", stretches: 2, waiting: { words: 1, payloads: 0 }, last: { status: "failed", error: GONE } });
    expect(asked.filter((r) => whom(r) === "keeper")).toHaveLength(0);

    // The session goes on: the next words wake a piece that takes them with the words that waited.
    broken.on = false;
    expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: and the second lamp.")).toBe("woken");
    expect(await stretches(s, 3)).toEqual([
      ["failed", GONE],
      ["failed", GONE],
      ["done", undefined],
    ]);
    const keeper = asked.filter((r) => whom(r) === "keeper");
    expect(keeper).toHaveLength(1);
    expect(all(keeper[0]!)).toContain("Fixture words: trim the lamp.");
    expect(all(keeper[0]!)).toContain("Fixture words: and the second lamp.");
  });
}

test("a piece woken by a say that did not wait fails before its input is laid where its agent cannot be made: woken once more, it fails so again, and its words wait in its inbox", async () => {
  const failing = { on: false };
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": KEEPER },
    // The lead's model is found; the keeper's is not, each time its piece asks for it.
    modelAsked: () => {
      if (failing.on) throw new Error("Fixture: the model's connection is gone.");
    },
    answers: by({
      chief: [
        () => {
          failing.on = true;
          return say("Fixture words: trim the lamp.", false);
        },
        reply("Fixture reply: the night is calm."),
      ],
    }),
  });

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });

  const failed = await stretches(s, 2);
  expect(failed.map(([status]) => status)).toEqual(["failed", "failed"]);
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ key: "keeper", state: "idle", stretches: 2, waiting: { words: 1, payloads: 0 }, last: { status: "failed" } });
  expect(s.trace.of("stretch_began")).toHaveLength(0);
});

/** What a waiter is told of a piece whose work failed before its first request (`said_ended` in `.prompts/delegation.md`, with `failed`, `why`, and `back`, as 4.47 (d) specifies). */
const failedLine = (why: string): string => `@keeper ended its work on your words without an answer: its work failed: ${why}. Your words are back in its inbox, and are taken up when it next works.`;

test("the lead whose say waited on a piece whose run could not be made is told the line for a piece whose work failed with its cause and that its words are back in its inbox", async () => {
  const broken = { on: false };
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": KEEPER },
    around: brokenTools(broken),
    answers: by({
      chief: [
        () => {
          broken.on = true;
          return say("Fixture words: trim the lamp.", true);
        },
        reply("Fixture reply: the night is calm."),
      ],
    }),
  });

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });

  expect(ended(s, "say").map((one) => one.text)).toEqual([failedLine(GONE)]);
  expect(await stretches(s, 2)).toEqual([
    ["failed", GONE],
    ["failed", GONE],
  ]);
});

test("the lead whose say waited on a piece whose agent could not be made is told the line for a piece whose work failed with its cause; the refusal is the piece's record's cause and its run's", async () => {
  const failing = { on: false };
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": KEEPER },
    // The lead's model is found; the keeper's is not, each time its piece asks for it.
    modelAsked: () => {
      if (failing.on) throw new Error("Fixture: the model's connection is gone.");
    },
    answers: by({
      chief: [
        () => {
          failing.on = true;
          return say("Fixture words: trim the lamp.", true);
        },
        reply("Fixture reply: the night is calm."),
      ],
    }),
  });

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });

  const failed = await stretches(s, 2);
  expect(failed.map(([status]) => status)).toEqual(["failed", "failed"]);
  const cause = failed[0]?.[1];
  expect(cause).toBeDefined();
  expect(cause).not.toBe("");
  expect(ended(s, "say").map((one) => one.text)).toEqual([failedLine(cause!)]);
});
