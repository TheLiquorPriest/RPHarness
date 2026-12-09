// The judging model of the `question:` rules (§5.4), as a turn runs it: after a message the lead
// finishes, the rule's question is put to a model in one call under the turn's limits, written from
// `.prompts/judge.md`; a yes puts the rule's text in front of the lead as every rule's text gets
// there. With `interrupt: always` the lead waits for the answer before its next call; without, it
// goes on, and an answer that comes once its work has ended is held for the next briefing. The
// judge's model is the rule's own, then the setting's. Where a classifier is named for rules' questions, it
// answers them first, against the rule's bar, and where it cannot, the judging model does. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { UsageDoc } from "@earendil-works/pi-durable";
import { Seat } from "../../src/durable/seat";
import type { Answer, Reply } from "../../src/testing/rig";
import { scriptedClassifier } from "../../src/testing/rig";
import { CHAT, gate, request, type Stage, stage, textOf, USER } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const QUESTION = "Does it promise a reward?";
const TEXT = "Fixture rule: no reward is promised here.";
const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [todo]\ngiven:\n  - briefing\n---\nFixture lead: you run the turn.\n";
const rule = (extra: string) => `---\ndescription: Fixture - a reward promised.\nagents: [lead]\nscope: [text]\nquestion: ${QUESTION}\n${extra}---\n${TEXT}\n`;

/** Every call's answer, by whose call it is: the judging model's (its request puts the question) or the lead's, each from its own list in order. */
function routed(lead: Reply[], judge: Answer[]): Answer[] {
  const route: Answer = (req) => {
    const judging = req.messages.some((message) => textOf(message).includes(QUESTION));
    const next = (judging ? judge : lead).shift();
    if (next === undefined) throw new Error("The fixture has no answer left for this call.");
    return typeof next === "function" ? next(req) : next;
  };
  return Array.from({ length: lead.length + judge.length }, () => route);
}

/** What one of the model's requests holds, as text. */
function sent(s: Stage, index: number): string {
  return s.model.requests[index]!.messages.map((message) => textOf(message)).join("\n");
}

test("with `interrupt: always` the lead waits for the answer before its next call, which has the rule's text; the judge runs on the rule's own connection, one call counted under the turn", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": rule("interrupt: always\njudge: fixture-judge\n") },
    answers: routed(
      [{ pieces: [{ text: "A reward awaits whoever climbs." }, { call: "todo", args: { items: [{ text: "climb the tower" }] } }] }, { pieces: [{ text: "<reply>The tower waits.</reply>" }] }],
      // The answer is slow to come. Nothing marks a lead that is waiting, and one that goes on reaches its
      // next call through the host's file reads, so only a real delay lets a lead that does not wait
      // show itself: it would make that call, without the rule's text, long before this answer.
      [
        async () => {
          const { promise, resolve } = Promise.withResolvers<void>();
          setTimeout(resolve, 30);
          await promise;
          return { pieces: [{ text: "Yes, it does." }] };
        },
      ],
    ),
  }));

  const { outcome } = await s.turn(request("t1", { lead: "lead" }));

  expect(outcome.status).toBe("released");
  // The lead's first call, the judge's, the lead's second.
  expect(sent(s, 1)).toContain(QUESTION);
  expect(sent(s, 1)).toContain("A reward awaits whoever climbs.");
  expect(sent(s, 2)).toContain(TEXT);
  expect(s.trace.of("rule_fired").map((record) => [record.event.firing.rule, record.event.firing.moment, record.event.firing.action])).toEqual([["fixture-reward", "after-message", "remind"]]);
  const judge = s.trace.of("agent_started").find((record) => record.agent?.parent !== undefined && record.event.definition === "lead");
  expect(judge?.event.connection).toBe("fixture-judge");
  expect(outcome.usage.calls).toBe(3);
});

test("a yes about the lead's last message gives it one more call before its run ends; the judge runs on the setting's connection, its start naming the rule and the agent", async () => {
  const slow = gate();
  const s = (open = await stage({
    config: "rules:\n  judge: fixture-setting\n",
    files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": rule("") },
    answers: routed([{ pieces: [{ text: "<reply>A reward awaits whoever climbs.</reply>" }] }, { pieces: [{ text: "Noted." }] }], [{ pieces: [{ hold: slow }, { text: "yes" }] }]),
  }));

  const first = s.turn(request("t1", { lead: "lead" }));
  // The judge is asked about the lead's last message; the lead's run waits for its answer.
  await s.trace.seen((record) => record.event.kind === "agent_started" && record.agent?.parent !== undefined);
  expect(s.trace.of("agent_ended").some((record) => record.agent?.parent === undefined)).toBe(false);
  slow.open();
  expect((await first).outcome.status).toBe("released");
  expect(s.trace.of("rule_fired").map((record) => record.event.firing.action)).toEqual(["follow-up"]);
  const judge = s.trace.of("agent_started").find((record) => record.agent?.parent !== undefined);
  expect(judge?.event.connection).toBe("fixture-setting");
  expect(judge?.event.judges?.rule).toBe("fixture-reward");
  // Its one more call carries the rule's text.
  expect(sent(s, s.model.requests.length - 1)).toContain(TEXT);
});

test("a turn stopped while a judge is being set up stops the judge too: no call is made after the stop, and the turn settles", async () => {
  const setting = Promise.withResolvers<void>();
  const letSet = gate();
  let asked = 0;
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": rule("interrupt: always\n") },
    // The judge's model is asked for after the lead's: held there, as a provider that stalls holds a run being set up.
    modelAsked: async () => {
      asked += 1;
      if (asked !== 2) return;
      setting.resolve();
      await letSet.opened;
    },
    answers: routed([{ pieces: [{ text: "<reply>A reward awaits whoever climbs.</reply>" }] }], [{ pieces: [{ text: "No." }] }]),
  }));
  const stop = new AbortController();
  const turn = s.turn(request("t1", { lead: "lead" }), undefined, stop.signal);
  await setting.promise;
  const made = s.model.requests.length;
  stop.abort();
  letSet.open();
  await turn;
  expect(s.model.requests.length).toBe(made);
  expect(s.model.requests.some((request) => request.messages.some((message) => textOf(message).includes(QUESTION)))).toBe(false);
});

// A classifier named for rules' questions (4.94): the question is put to it first, and fires where how likely yes is
// reaches the rule's bar; where it cannot answer, the question goes to the judging model as with none named.

/** The settings that name the scripted classifier for rules' questions. */
const CLASSIFIED = "rules:\n  classifier:\n    connection: fixture-classifier\n    model: scripted-classifier\n";
/** The scripted classifier's price, in dollars a million tokens read. */
const CLASSIFIER_COST = { input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0 };

/** Whether any of the model's requests put the question: the judging model was asked. */
function judged(s: Stage): number {
  return s.model.requests.filter((request) => request.messages.some((message) => textOf(message).includes(QUESTION))).length;
}

test("a question is answered by the classifier named for it: the lead waits for it, the rule fires where yes is likely enough, no chat model is asked, and its call is told and counted as a judge's", async () => {
  const classifier = scriptedClassifier([{ probability: 0.8, input: 40 }], { cost: CLASSIFIER_COST });
  const s = (open = await stage({
    config: CLASSIFIED,
    classifier,
    files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": rule("interrupt: always\n") },
    answers: [{ pieces: [{ text: "A reward awaits whoever climbs." }, { call: "todo", args: { items: [{ text: "climb the tower" }] } }] }, { pieces: [{ text: "<reply>The tower waits.</reply>" }] }],
  }));
  const { outcome } = await s.turn(request("t1", { lead: "lead" }));
  expect(outcome.status).toBe("released");
  expect(judged(s)).toBe(0);
  // The lead's second call carries the rule's text.
  expect(sent(s, 1)).toContain(TEXT);
  // The classifier is handed the question as the shipped part puts it, and what was written under its key.
  expect(classifier.requests).toHaveLength(1);
  const [asked] = classifier.requests;
  expect(asked?.context.questions).toEqual({ rule_question: { type: "bool", instructions: `${QUESTION}\n\nIt is asked of what was written.`, criteria: { true: "Yes - what the question asks is so in the text.", false: "No - it is not so in the text." } } });
  expect(String(asked?.context.state["text"])).toContain("A reward awaits whoever climbs.");
  expect(s.trace.of("rule_classified").map((record) => record.event)).toEqual([{ kind: "rule_classified", rule: "fixture-reward", path: "@global/.rules/fixture-reward.md", probability: 0.8, bar: 0.5, fired: true }]);
  expect(s.trace.of("rule_fired").map((record) => record.event.firing.rule)).toEqual(["fixture-reward"]);
  const started = s.trace.of("agent_started").find((record) => record.event.operation === "judge");
  expect(started?.event).toMatchObject({ connection: "fixture-classifier", model: "scripted-classifier", judges: { rule: "fixture-reward" } });
  const ended = s.trace.of("call_ended").find((record) => record.agent?.id === started?.agent?.id);
  expect(ended?.event.usage).toMatchObject({ calls: 1, input: 40 });
  expect(ended?.event.usage.cost?.total).toBeCloseTo(0.000004, 12);
  // Two calls of the lead's and the classifier's one.
  expect(outcome.usage.calls).toBe(3);
});

test("a rule's own bar stands over the setting's, and a likelihood that reaches the bar fires while one below it does not", async () => {
  const fires = async (likely: number, extra: string): Promise<boolean> => {
    const s = await stage({
      config: CLASSIFIED,
      classifier: scriptedClassifier([{ probability: likely }]),
      files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": rule(extra) },
      answers: [{ pieces: [{ text: "<reply>A reward awaits whoever climbs.</reply>" }] }, { pieces: [{ text: "Noted." }] }],
    });
    try {
      await s.turn(request("t1", { lead: "lead" }));
      return s.trace.of("rule_classified").map((record) => record.event.fired)[0] ?? false;
    } finally {
      await s.close();
    }
  };
  expect(await fires(0.3, "bar: 0.2\n")).toBe(true);
  expect(await fires(0.3, "")).toBe(false);
  expect(await fires(0.5, "")).toBe(true);
});

test("where the classifier fails, each question goes to the judging model as with none named, said once for each question in the trace and once in the run's log", async () => {
  const failure = { code: "failed", connection: "fixture-classifier", model: "scripted-classifier", kind: "overloaded", status: 429, tries: 3 } as const;
  const s = (open = await stage({
    config: CLASSIFIED,
    classifier: scriptedClassifier([{ failure }, { failure }]),
    files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": rule("interrupt: always\nrepeat: always\n") },
    answers: routed([{ pieces: [{ text: "A reward awaits whoever climbs." }, { call: "todo", args: { items: [{ text: "climb the tower" }] } }] }, { pieces: [{ text: "<reply>The tower waits.</reply>" }] }], [{ pieces: [{ text: "No." }] }, { pieces: [{ text: "No." }] }]),
  }));
  const { outcome } = await s.turn(request("t1", { lead: "lead" }));
  expect(outcome.status).toBe("released");
  expect(judged(s)).toBe(2);
  expect(s.trace.of("rule_unclassified").map((record) => [record.agent?.parent, record.event.failure])).toEqual([[undefined, failure], [undefined, failure]]);
  expect(s.logged.filter((line) => line.message.startsWith("A rule's question was put to the judging model"))).toEqual([{ level: "warn", message: "A rule's question was put to the judging model: the classifier named for rules' questions could not answer it.", fields: { rule: "fixture-reward", path: "@global/.rules/fixture-reward.md", code: "failed", connection: "fixture-classifier" } }]);
});

test("a classifier that answers how likely yes is past 0 to 1 gave no answer: the question goes to the judging model with that cause, and the rule fires as the judge says", async () => {
  const s = (open = await stage({
    config: CLASSIFIED,
    classifier: scriptedClassifier([{ probability: 1.5 }, { probability: -0.2 }]),
    files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": rule("interrupt: always\nrepeat: always\nbar: 0\n") },
    answers: routed([{ pieces: [{ text: "A reward awaits whoever climbs." }, { call: "todo", args: { items: [{ text: "climb the tower" }] } }] }, { pieces: [{ text: "<reply>The tower waits.</reply>" }] }], [{ pieces: [{ text: "No." }] }, { pieces: [{ text: "No." }] }]),
  }));
  const { outcome } = await s.turn(request("t1", { lead: "lead" }));
  expect(outcome.status).toBe("released");
  expect(judged(s)).toBe(2);
  expect(s.trace.of("rule_fired")).toEqual([]);
  expect(s.trace.of("rule_unclassified").map((record) => record.event.failure)).toEqual([1.5, -0.2].map((probability) => ({ code: "no_answer", connection: "fixture-classifier", model: "scripted-classifier", tries: 1, probability })));
  expect(s.logged.filter((line) => line.message.startsWith("A rule's question was put to the judging model")).map((line) => line.fields?.["code"])).toEqual(["no_answer"]);
});

test("a classifier that fails where its script gave no failure fails as a provider's call does: the question goes to the judging model", async () => {
  const s = (open = await stage({
    config: CLASSIFIED,
    classifier: scriptedClassifier([]),
    files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": rule("interrupt: always\n") },
    answers: routed([{ pieces: [{ text: "A reward awaits whoever climbs." }, { call: "todo", args: { items: [{ text: "climb the tower" }] } }] }, { pieces: [{ text: "<reply>The tower waits.</reply>" }] }], [{ pieces: [{ text: "No." }] }, { pieces: [{ text: "No." }] }]),
  }));
  const { outcome } = await s.turn(request("t1", { lead: "lead" }));
  expect(outcome.status).toBe("released");
  // Each of the lead's two texts: the classifier fails, and the judging model is asked.
  expect(judged(s)).toBe(2);
  const failed = { code: "failed", connection: "fixture-classifier", model: "scripted-classifier", kind: "other", said: "The scripted classifier has no answer left for this question.", tries: 1 } as const;
  expect(s.trace.of("rule_unclassified").map((record) => record.event.failure)).toEqual([failed, failed]);
});

test("a rule that names its own judge is asked of that judge though a classifier is named", async () => {
  const classifier = scriptedClassifier([]);
  const s = (open = await stage({
    config: CLASSIFIED,
    classifier,
    files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": rule("judge: fixture-judge\n") },
    answers: routed([{ pieces: [{ text: "<reply>A reward awaits whoever climbs.</reply>" }] }, { pieces: [{ text: "Noted." }] }], [{ pieces: [{ text: "yes" }] }]),
  }));
  await s.turn(request("t1", { lead: "lead" }));
  expect(classifier.requests).toHaveLength(0);
  expect(judged(s)).toBe(1);
  expect(s.trace.of("rule_fired").map((record) => record.event.firing.rule)).toEqual(["fixture-reward"]);
});

test("a classifier whose connection is gone is shown on the Rules page on a rule whose question would go to it, the rule still in force, and not on one that names its own judge; its questions go to the judging model", async () => {
  const s = (open = await stage({
    config: CLASSIFIED,
    classifier: scriptedClassifier([], { cannot: { code: "connection_gone", connection: "fixture-classifier" } }),
    files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": rule(""), ".rules/fixture-judged.md": rule("judge: fixture-judge\n") },
    answers: routed([{ pieces: [{ text: "<reply>A reward awaits whoever climbs.</reply>" }] }], [{ pieces: [{ text: "No." }] }, { pieces: [{ text: "No." }] }]),
  }));
  const views = await s.harness.rules.list(request("t0").scope);
  expect(views.find((view) => view.name === "fixture-reward")).toMatchObject({ inForce: true, classifier: "connection" });
  const judgedRule = views.find((view) => view.name === "fixture-judged");
  expect(judgedRule?.inForce).toBe(true);
  expect(judgedRule?.classifier).toBeUndefined();
  await s.turn(request("t1", { lead: "lead" }));
  expect(s.trace.of("rule_unclassified").map((record) => [record.event.rule, record.event.failure.code])).toEqual([["fixture-reward", "connection_gone"]]);
  expect(judged(s)).toBe(2);
});

/** The ledgers of the conversations that spent anything in a session's database, read after a restart: each one's models, by key. */
async function spentLedgers(s: Stage, session: string): Promise<Record<string, { input: number; output: number; cost: { total: number } }>[]> {
  const file = await s.env.durable!.file({ user: USER, chat: CHAT, session });
  await s.restart(true);
  const seat = await Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: () => undefined });
  try {
    const conversations = await seat.harness.commit((tx) => tx.scanConversations({}, 500), BACKGROUND_CONTEXT);
    const ledgers = await Promise.all(conversations.items.map((record) => seat.harness.snapshot(UsageDoc, record.id, BACKGROUND_CONTEXT)));
    return ledgers.flatMap((ledger) => (ledger !== undefined && Object.keys(ledger.models).length > 0 ? [ledger.models] : []));
  } finally {
    await seat.close();
  }
}

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the tower.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you keep the tower's records.\n";
const asked = (agents: string, scope: string, extra = "") => `---\ndescription: Fixture - a reward promised.\nagents: [${agents}]\nscope: [${scope}]\nquestion: ${QUESTION}\n${extra}---\n${TEXT}\n`;

test("what the classifier spent is kept in Pi's ledger of the asking agent's conversation, under the classifier's model, whenever it is answered, and no conversation is made for it: for what was written, for the reply, and for a job's", async () => {
  const cases: { label: string; files: Record<string, string>; answers: Answer[]; job?: true }[] = [
    {
      label: "what was written, at once",
      files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": asked("lead", "text", "interrupt: always\n") },
      answers: [{ pieces: [{ text: "A reward awaits whoever climbs." }, { call: "todo", args: { items: [{ text: "climb the tower" }] } }] }, { pieces: [{ text: "<reply>The tower waits.</reply>" }] }],
    },
    {
      label: "the reply",
      files: { ".agents/lead.md": LEAD, ".rules/fixture-reward.md": asked("lead", "reply") },
      answers: [{ pieces: [{ text: "<reply>A reward awaits whoever climbs.</reply>" }] }, { pieces: [{ text: "Noted." }] }],
    },
    {
      label: "a job's",
      files: { ".agents/keeper.md": KEEPER, ".rules/fixture-reward.md": asked("keeper", "text") },
      answers: [{ pieces: [{ text: "A reward awaits whoever climbs." }] }, { pieces: [{ text: "Noted." }] }],
      job: true,
    },
  ];
  for (const { label, files, answers, job } of cases) {
    // The reply's question is answered once the lead's work has ended: the classifier's part is read only then.
    let ended = async (): Promise<void> => undefined;
    const s = (open = await stage({
      durable: true,
      config: CLASSIFIED,
      classifier: scriptedClassifier([{ probability: 0.8, input: 40 }], { cost: CLASSIFIER_COST }),
      files,
      answers,
      filesPort: (inner) => ({
        layers: (scope) => inner.layers(scope),
        readBytes: (scope, path, span) => inner.readBytes(scope, path, span),
        places: (scope) => inner.places(scope),
        find: (scope, query) => inner.find(scope, query),
        read: async (scope, path, range) => {
          if (path.endsWith(".prompts/classifier.md")) await ended();
          return inner.read(scope, path, range);
        },
        write: (scope, path, op, by) => inner.write(scope, path, op, by),
      }),
    }));
    if (label === "the reply") ended = () => s.trace.seen((record) => record.event.kind === "agent_ended" && record.agent?.definition === "lead");
    let session = "s1";
    if (job === true) {
      const started = await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Keep the records." });
      if ("refused" in started) throw new Error(`The job was refused: ${JSON.stringify(started)}`);
      session = started.scope.session;
      await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done") && s.trace.of("rule_classified").length > 0);
    } else await s.turn(request("t1", { lead: "lead" }));
    // One conversation spent anything, the asking agent's: its own calls and the classifier's beside them.
    const spent = await spentLedgers(s, session);
    const classified = spent.map((models) => models["rig-classifier/scripted-classifier"]);
    expect({ label, conversations: spent.length, keys: spent.map((models) => Object.keys(models).sort()), input: classified[0]?.input }).toEqual({ label, conversations: 1, keys: [["rig-classifier/scripted-classifier", "rig/scripted"]], input: 40 });
    expect(classified[0]?.cost.total).toBeCloseTo(0.000004, 12);
    await s.close();
    open = undefined;
  }
});
