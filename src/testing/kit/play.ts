// What the kit's parts that play the harness share (release 1.2.2's design, section 6): the seed they
// are played on, the kit's agent definitions, what a host declares it gives of the optional ports
// those parts need, and a play of turns over a host made for one case: the harness built over the
// host's whole environment, each definition answering from a script of its own, the trace recorded
// on its way to the host's. Every name and text is invented.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalAsk, ApprovalSettled, ApprovalsPort, Environment, Harness, JsonObject, LanePermission, NamesPort, PromptMessage, ReplyError, ReplySink, Scope, TraceEvent, TraceRecord, TurnOutcome, Usage } from "../../contract/index";
import { createHarness } from "../../harness/index";
import { SHIPPED_GUIDANCE } from "../../harness/shipped";
import { hostDisk, machineEnv } from "../../hosts/disk";
import { type Answer, scriptedModel, type ScriptedModel, scriptedSource } from "../rig/index";
import { expect, test } from "bun:test";
import type { KitFactory, KitHost } from "./context";
import { KIT_SEED, type KitFile, type KitSeed } from "./seed";

/**
 * The optional ports for standing sessions and shared windows a host gives, as its run of the kit
 * declares them. The kit holds a host to each it declares, and fails a host that gives one without
 * declaring it (giving `durable` is giving standing sessions: the harness runs them on any host that
 * gives it); a case that needs one the host does not declare is not asked, and says so in its name.
 */
export interface KitGives {
  /** Standing sessions: the host gives `durable`, and the kit's standing sessions are played on it. */
  standing?: true;
  /** `ChatPort.line`, with the factory's `plays.turn` and `plays.left` keeping the turns the kit plays. */
  line?: true;
  /** `ChatPort.source`. */
  source?: true;
  /** `NamesPort.played`, which knows the seed's cast. */
  played?: true;
  /** `Places.windows`, the folder of the chat's own shared windows. */
  windows?: true;
  /** `FilesPort.carried`, which gives the seed's carried keys (`KitSeed.carried`). */
  carried?: true;
  /** `FilesPort.watch`, whose reports the kit waits for. */
  watch?: true;
  /** Questions kept by the host (`ApprovalsPort.asked` answering none), and the means to set a lane's setting and a write tool of the host's on a lane to call. */
  approvals?: KitApprovals;
}

/** What the kit needs of a host to ask its questions (part `approvals`). */
export interface KitApprovals {
  /** Sets the user's setting of `lane` for `scope`, in the host made over `place`, as its user would. */
  set(place: string, scope: Scope, lane: string, to: LanePermission): Promise<void>;
  /** A write tool of the host's on a lane, and arguments it runs with. */
  tool: { name: string; lane: string; args: JsonObject };
}

/** The kit's cast: the characters the play seed's chat keeps, which `NamesPort.played` finds by id or by name. */
export const KIT_CAST = [
  { id: "kit-c-1", name: "Wren Alder" },
  { id: "kit-c-2", name: "Tamsin" },
] as const;

const definition = (name: string, header: string, body: string): KitFile => ({ level: "global", path: `.agents/${name}.md`, text: `---\nname: ${name}\ndescription: The kit's ${name}.\nmodel: ${name}\n${header}---\n${body}\n` });

/** The kit's agent definitions, at the global level. Each runs on a model of its own name, so each answers from its own script. */
export const KIT_DEFINITIONS: readonly KitFile[] = [
  definition("kit-chief", "tools: [say, listen, delegate, window, window_write]\n", "The kit's lead: it runs the kit's turns."),
  definition("kit-editor", "writer: kit-writer\ntools: [write_reply, reply_edit, reply_release]\n", "The kit's editor: it leads a turn whose reply a writer drafts."),
  definition("kit-writer", "tools: []\ngiven: [brief]\n", "The kit's writer: it writes the part of the reply it is asked for."),
  definition("kit-herald", 'tools: [say]\nspeaks: ["@kit-gm"]\n', "The kit's herald: it leads a turn and speaks to the keeper of rulings alone."),
  definition("kit-gm", "standing: true\ntools: [say, window, window_write]\n", "The kit's keeper of rulings: it rules on what it is asked."),
  definition("kit-watch", "standing: true\ntools: [window]\n", "The kit's watch: it keeps an eye on the harbor."),
  definition("kit-keeper", 'standing: true\ntools: []\ngiven: ["first:file:persistent-workspace/story/threads.md"]\n', "The kit's keeper: it keeps the story's threads."),
  definition("kit-character", "standing: true\ntools: [say]\n", "The kit's character: it plays {{plays}}."),
  definition("kit-scribe", "tools: [say, window, window_write]\n", "The kit's scribe: it writes down what it is asked to."),
  definition("kit-runner", "tools: []\n", "The kit's runner: it carries what it is handed."),
  definition("kit-clerk", "tools: [tool_search, tool_use]\n", "The kit's clerk: it finds the host's tools and calls them."),
  definition("kit-teller", "tools: [listen]\ngiven: [prompt:*]\n", "The kit's teller: it tells the story from what the chat sent."),
];

/** Every file of a folder of this machine's (RPH's own shipped files), by its path below it, dotted folders too, read through Pi's environment of this machine. */
async function filesUnder(root: string, at = "", disk = hostDisk(machineEnv(), { flushFolders: false })): Promise<{ path: string; text: string }[]> {
  const out: { path: string; text: string }[] = [];
  for (const entry of (await disk.list(join(root, at))) ?? []) {
    const path = at === "" ? entry.name : `${at}/${entry.name}`;
    if (entry.kind === "directory") out.push(...(await filesUnder(root, path, disk)));
    else if (entry.kind === "file") out.push({ path, text: (await disk.text(join(root, path))) ?? "" });
  }
  return out;
}

let laid: Promise<KitSeed> | undefined;

/**
 * The seed the parts that play the harness are played on: the kit's chat (its messages, lore and
 * chat-level files) with RPH's own shipped files as its shipped level, the kit's definitions at the
 * global level, and its cast. A host lays it as it lays the kit's seed.
 */
export function kitPlaySeed(): Promise<KitSeed> {
  laid ??= filesUnder(SHIPPED_GUIDANCE).then((shipped) => ({
    ...KIT_SEED,
    files: [...shipped.map((f): KitFile => ({ level: "shipped", ...f })), ...KIT_DEFINITIONS, ...KIT_SEED.files.filter((f) => f.level === "chat")],
    cast: KIT_CAST.map((c) => ({ ...c })),
  }));
  return laid;
}

/** A sink that keeps nothing: the kit reads a turn by its outcome, the trace and the harness. */
const SINK: ReplySink = {
  progress: () => undefined,
  content: () => undefined,
  finish: (_usage: Usage) => undefined,
  error: (_e: ReplyError) => undefined,
};

/** The kit's prompt for a turn: what its chat application sent. */
const PROMPT: PromptMessage[] = [
  { role: "system", content: "You are the narrator of a quiet coastal story." },
  { role: "user", content: "I watch the harbor from the lamp room.", name: "Tamsin" },
];

/** A played record of one kind. */
export type Of<K extends TraceEvent["kind"]> = TraceRecord & { event: Extract<TraceEvent, { kind: K }> };

/** One case's play: a host made over a folder of its own, and the harness over it. */
export interface KitPlay {
  host: KitHost;
  /** The folder the host is made over. */
  place: string;
  /** What the host's `approvals` was told, in order, across restarts. */
  questions: { asked: ApprovalAsk[]; settled: [string, ApprovalSettled][] };
  harness: Harness;
  scope: Scope & { turn: string };
  /** Each definition's scripted model, by its name. */
  models: Record<string, ScriptedModel>;
  /** Every trace record, in the order the harness gave them. */
  records: TraceRecord[];
  of<K extends TraceEvent["kind"]>(kind: K): Of<K>[];
  /** Resolves once a record that `matches` has come. */
  seen(matches: (record: TraceRecord) => boolean): Promise<void>;
  /** Resolves once `holds` says so, asked again at each trace record and each thing the host's `approvals` is told. */
  until(holds: () => boolean): Promise<void>;
  /** Each `played` asked of the host, with the definition it was told. */
  played: { plays: string; definition?: string }[];
  /** A turn answered, led by `lead`; `parent`: the turn it follows (none for the first); `signal`: its stop. */
  turn(turn: string, lead: string, parent?: string, signal?: AbortSignal): Promise<TurnOutcome>;
  /** A turn resumed after a restart or unfinished run, led by `lead`. */
  resume(turn: string, lead: string, parent?: string, signal?: AbortSignal): Promise<TurnOutcome>;
  /** A turn swiped away: the host told, then the harness. */
  left(turn: string): Promise<void>;
  /** The harness closed and the host ended, then both made again over the same folder, as a process started again finds them. */
  restart(): Promise<void>;
  close(): Promise<void>;
}

/** The scripts of a case, by definition: every call of that definition's agents takes the next. */
export type KitScripts = Partial<Record<string, Answer[]>>;

/** Makes a play over a new folder, the play seed laid there by the host's own factory. */
export async function kitPlay(make: KitFactory, scripts: KitScripts): Promise<KitPlay> {
  const seed = await kitPlaySeed();
  const place = await mkdtemp(join(tmpdir(), "rph-kit-play-"));
  let host: KitHost | undefined;
  let harness: ReturnType<typeof createHarness> | undefined;
  try {
    const records: TraceRecord[] = [];
    const waiting: { matches: (record: TraceRecord) => boolean; done: () => void }[] = [];
    const holding: { holds: () => boolean; done: () => void }[] = [];
    const check = (): void => {
      for (const h of holding.splice(0)) {
        if (h.holds()) h.done();
        else holding.push(h);
      }
    };
    const played: KitPlay["played"] = [];
    const questions: KitPlay["questions"] = { asked: [], settled: [] };
    const models: Record<string, ScriptedModel> = {};
    for (const d of KIT_DEFINITIONS) {
      const name = /^name: (.+)$/m.exec(d.text)?.[1] ?? "";
      models[name] = scriptedModel(scripts[name] ?? [], { contextWindow: 64_000, maxTokens: 4_000 });
    }
    const source = scriptedSource(models, seed.scope.user);

    const over = (host: KitHost): Environment => {
      const env = host.env;
      const names: NamesPort | undefined =
        env.names === undefined
          ? undefined
          : {
              agent: (scope, agent, nth) => env.names!.agent(scope, agent, nth),
              ...(env.names.played !== undefined
                ? {
                    played: (scope, plays, definition) => {
                      played.push({ plays, ...(definition !== undefined ? { definition } : {}) });
                      return env.names!.played!(scope, plays, definition);
                    },
                  }
                : {}),
              ...(env.names.near !== undefined ? { near: (scope, definition, name) => env.names!.near!(scope, definition, name) } : {}),
            };
      const asks = env.approvals;
      const approvals: ApprovalsPort | undefined =
        asks === undefined
          ? undefined
          : {
              permission: (scope, lane) => asks.permission(scope, lane),
              asked: async (scope, ask) => (questions.asked.push(ask), check(), asks.asked(scope, ask)),
              settled: async (scope, id, how) => (questions.settled.push([id, how]), check(), asks.settled(scope, id, how)),
            };
      return {
        ...env,
        ...(names !== undefined ? { names } : {}),
        ...(approvals !== undefined ? { approvals } : {}),
        trace: {
          event(record) {
            records.push(record);
            env.trace.event(record);
            for (const w of waiting.splice(0)) {
              if (w.matches(record)) w.done();
              else waiting.push(w);
            }
            check();
          },
          delta: (delta) => env.trace.delta(delta),
          flush: () => env.trace.flush(),
        },
      };
    };

    host = await make(seed, place);
    harness = createHarness(over(host), { models: source });
    let activeHost = host;
    let activeHarness = harness;
    let closed: Promise<void> | undefined;
    const scope = { ...seed.scope, turn: "kit-play-1" };
    const play: KitPlay = {
      host: activeHost,
      place,
      questions,
      harness: activeHarness,
      scope,
      models,
      records,
      played,
      of: <K extends TraceEvent["kind"]>(kind: K) => records.filter((r): r is Of<K> => r.event.kind === kind),
      seen(matches) {
        if (records.some(matches)) return Promise.resolve();
        const { promise, resolve } = Promise.withResolvers<void>();
        waiting.push({ matches, done: resolve });
        return promise;
      },
      until(holds) {
        if (holds()) return Promise.resolve();
        const { promise, resolve } = Promise.withResolvers<void>();
        holding.push({ holds, done: resolve });
        return promise;
      },
      async turn(turn, lead, parent, signal) {
        const at = { ...scope, turn };
        await activeHost.plays?.turn(at, PROMPT, parent);
        return activeHarness.answer({ scope: at, ...(parent !== undefined ? { parent } : {}), kind: "new", lead, prompt: PROMPT, briefing: [], carry: "nothing", since: [] }, SINK, signal ?? new AbortController().signal);
      },
      async resume(turn, lead, parent, signal) {
        const at = { ...scope, turn };
        return activeHarness.answer({ scope: at, ...(parent !== undefined ? { parent } : {}), kind: "new", lead, prompt: PROMPT, briefing: [], carry: "nothing", since: [], resume: {} }, SINK, signal ?? new AbortController().signal);
      },
      async left(turn) {
        const at = { ...scope, turn };
        await activeHost.plays?.left(at);
        await activeHarness.turnLeft(at);
      },
      async restart() {
        await activeHarness.close();
        await activeHost.close();
        activeHost = play.host = await make(seed, place);
        activeHarness = play.harness = createHarness(over(activeHost), { models: source });
      },
      close() {
        closed ??= (async () => {
          try {
            await activeHarness.close();
          } finally {
            try {
              await activeHost.close();
            } finally {
              await rm(place, { recursive: true, force: true });
            }
          }
        })();
        return closed;
      },
    };
    return play;
  } catch (error) {
    try {
      await harness?.close();
    } finally {
      try {
        await host?.close();
      } finally {
        await rm(place, { recursive: true, force: true });
      }
    }
    throw error;
  }
}

/** A case played on its own host, closed whatever becomes of it. */
export async function played(make: KitFactory, scripts: KitScripts, body: (play: KitPlay) => Promise<void>): Promise<void> {
  const play = await kitPlay(make, scripts);
  try {
    await body(play);
  } finally {
    await play.close();
  }
}

/** What an optional port the kit asks of a host is called, for a case that is not asked without it. */
const PORT_NAMES: Record<keyof KitGives, string> = {
  standing: "standing sessions (the `durable` port)",
  line: "`ChatPort.line` with the factory's `plays`",
  source: "`ChatPort.source`",
  played: "`NamesPort.played`",
  windows: "`Places.windows`",
  carried: "`FilesPort.carried`",
  watch: "`FilesPort.watch`",
  approvals: "questions the host keeps, with a lane to set and a write tool on it (`KitGives.approvals`)",
};

/**
 * A case that needs what `needs` names: asked where the host's run of the kit declares all of it;
 * otherwise registered as skipped, its name saying it is not asked and for want of what.
 */
export function caseNeeding(gives: KitGives, needs: readonly (keyof KitGives)[], name: string, body: () => Promise<void>, timeout = 30_000): void {
  const lacking = needs.filter((n) => gives[n] === undefined);
  if (lacking.length === 0) test(name, body, timeout);
  else test.skip(`${name} (skipped: not asked: the host's run of the kit does not declare ${lacking.map((n) => PORT_NAMES[n]).join(" or ")})`, body);
}

/**
 * The cases every run of a part asks: the host gives what its run of the kit declares, and nothing
 * of these ports it does not declare, so a host that has one is held to it (a host that gives
 * `durable` gives standing sessions, since the harness runs them on any host that gives it); and a
 * call that failed is made again inside the run it failed in, as Pi's retries make it, which an
 * install of RPH without the patches it ships for Pi does not do.
 */
export function gaveCases(make: KitFactory, gives: KitGives): void {
  test("the host gives the optional ports its run of the kit declares, and none it does not", async () => {
    const seed = await kitPlaySeed();
    const place = await mkdtemp(join(tmpdir(), "rph-kit-gives-"));
    let host: KitHost | undefined;
    try {
      host = await make(seed, place);
      const env = host.env;
      const places = await env.files.places(seed.scope);
      const given = {
        standing: env.durable !== undefined,
        line: env.chat.line !== undefined,
        source: env.chat.source !== undefined,
        played: env.names?.played !== undefined,
        windows: places.windows !== undefined,
        carried: env.files.carried !== undefined,
        watch: env.files.watch !== undefined,
      };
      const declared = { standing: gives.standing === true, line: gives.line === true, source: gives.source === true, played: gives.played === true, windows: gives.windows === true, carried: gives.carried === true, watch: gives.watch === true };
      expect(given).toEqual(declared);
      if (gives.line === true) expect(host.plays).toBeDefined();
    } finally {
      try {
        await host?.close();
      } finally {
        await rm(place, { recursive: true, force: true });
      }
    }
  });

  test("a call whose stream dropped is made again in the same run, and the turn's reply is released", () =>
    played(make, { "kit-chief": [{ pieces: [], end: "cut" }, { pieces: [{ text: "<reply>Carried on.</reply>" }] }] }, async (play) => {
      const outcome = await play.turn("kit-play-1", "kit-chief");
      expect([outcome.status, play.models["kit-chief"]?.requests.length]).toEqual(["released", 2]);
      expect(play.of("call_failed").map((record) => [record.event.failure, record.event.retried, record.event.tries])).toEqual([["connection", true, 1]]);
    }),
  );

  test("an overflow compacts older work through Pi's CompactionTask with RPH's summary framing and none of Pi's own words", () => {
    const firstNote = "Kit note one: the harbor bell was checked. ".repeat(20);
    // Large enough to exceed the shipped `keepRecentTokens` (20,000) so Pi's `selectCut` keeps this round verbatim and compacts the earlier round.
    const secondNote = "Kit note two: the tide log was inspected. ".repeat(1_600);
    const summary = "Kit summary: the harbor bell was checked.";
    let step = 0;
    const script: Answer = (req) => {
      if (req.tools.length === 0) return { pieces: [{ text: summary }] };
      step += 1;
      if (step === 1) return { pieces: [{ text: firstNote }, { call: "window", args: { list: true }, id: "kit-w-1" }] };
      if (step === 2) return { pieces: [{ text: secondNote }, { call: "window", args: { list: true }, id: "kit-w-2" }] };
      if (step === 3) return { pieces: [], end: { error: "prompt is too long: 70000 tokens > 64000 maximum" } };
      return { pieces: [{ text: "<reply>Compacted and carried on.</reply>" }] };
    };
    return played(make, { "kit-chief": Array.from({ length: 6 }, () => script) }, async (play) => {
      const outcome = await play.turn("kit-play-compact", "kit-chief");
      expect(outcome.status).toBe("released");
      expect(play.of("compacted").map((record) => [record.event.of, record.event.reason])).toEqual([["run", "refused"]]);
      const model = play.models["kit-chief"]!;
      const last = requestText(model, model.requests.length - 1);
      expect(last).toContain(summary);
      expect(last).toContain("# Your earlier work in this run, in short");
      expect(last).not.toContain("Kit note one: the harbor bell was checked.");
      for (let i = 0; i < model.requests.length; i += 1) {
        const text = requestText(model, i);
        expect(text).not.toContain("You are a context summarization assistant");
        expect(text).not.toContain("The conversation history before this point was compacted");
      }
    });
  });
}

/** The text of a tool's answer. */
export function resultText(record: Of<"tool_ended"> | undefined): string {
  return record?.event.result.content.map((part) => (part.type === "text" ? part.text : "")).join("") ?? "";
}

/** Every word of a request the scripted model received, its messages laid end to end. */
export function requestText(model: ScriptedModel, index: number): string {
  const request = model.requests[index];
  if (request === undefined) return "";
  return request.messages
    .map((message) => (typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : part.type === "toolCall" ? JSON.stringify(part.arguments) : "")).join("\n")))
    .join("\n");
}
