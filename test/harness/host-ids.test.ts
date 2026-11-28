// Store keys built from a host's ids (patch 1.2.1.2.02): the contract puts no rule on a chat's or a
// session's id, and holds the store to keys of letters, digits, `.`, `_` and `-`. A host whose ids
// break that rule (`~no-chat`, a space, a slash, a letter outside ASCII) is stood in front of the
// folder host, whose store holds the rule; every read a host's pages make, and a turn, go through,
// and every key RPH wrote is one the store took. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Environment, TurnRequest } from "../../src/contract";
import { CHAT, request, type Stage, stage, USER, WatchedSink } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you answer about the lighthouse.\n";

/**
 * The folder host behind a host whose chat and session ids are `ids`' keys: every port but the store
 * is asked with the folder host's own ids in their place, wherever a scope says them. The store is
 * the folder host's, given what RPH gives it.
 */
function renamed(ids: Record<string, string>): (env: Environment) => Environment {
  const id = (value: unknown): unknown => (typeof value === "string" ? (ids[value] ?? value) : value);
  const scoped = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(scoped);
    if (typeof value !== "object" || value === null || Object.getPrototypeOf(value) !== Object.prototype) return value;
    const object = value as Record<string, unknown>;
    if (typeof object["user"] === "string") return { ...object, ...("chat" in object ? { chat: id(object["chat"]) } : {}), ...("session" in object ? { session: id(object["session"]) } : {}), ...("scope" in object ? { scope: scoped(object["scope"]) } : {}) };
    return "scope" in object ? { ...object, scope: scoped(object["scope"]) } : value;
  };
  const port = <T extends object>(inner: T): T =>
    new Proxy(inner, {
      get(target, name, receiver) {
        const member = Reflect.get(target, name, receiver);
        if (typeof member !== "function") return member;
        return (...args: unknown[]) => member.apply(target, args.map(scoped));
      },
    });
  return (env) => {
    const out: Record<string, unknown> = { ...env };
    for (const [name, value] of Object.entries(env)) {
      if (name === "store" || name === "clock" || name === "log" || typeof value !== "object" || value === null) continue;
      out[name] = port(value);
    }
    return out as unknown as Environment;
  };
}

for (const chat of ["~no-chat", "a chat", "a/b", "Café"]) {
  test(`a host's chat ${JSON.stringify(chat)} and its session's id of the same make, which no store key could hold as they are, go through every page's read and a turn`, async () => {
    const session = `${chat} s1`;
    const s = (open = await stage({ files: { ".agents/keeper.md": KEEPER }, around: renamed({ [chat]: CHAT, [session]: "s1" }), answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] }));
    const scope = { user: USER, chat, session };
    const h = s.harness;
    // The pages' reads, before anything was played and after.
    const reads = async (): Promise<void> => {
      expect((await h.definitions.list(scope)).map((one) => one.name)).toContain("keeper");
      expect((await h.definitions.stack(scope, "keeper")).length).toBeGreaterThan(0);
      expect(await h.definitions.declared(scope, "keeper")).toBeDefined();
      expect(Array.isArray(await h.definitions.tools(scope))).toBe(true);
      expect(Array.isArray(await h.rules.list(scope))).toBe(true);
      expect(Array.isArray(await h.rules.facts(scope))).toBe(true);
      expect(await h.parts.preview(scope, "prompt", "tool-notices")).toBeDefined();
      expect(Array.isArray(await h.problems(scope))).toBe(true);
      await h.sessions.get(scope);
      await h.sessions.list(USER, chat);
    };
    await reads();
    const asked: TurnRequest = { ...request("t1", { lead: "keeper" }), scope: { ...scope, turn: "t1" } };
    // The prompt is the folder host's to hold, under its own ids; the turn is asked under the host's.
    await s.host.givePrompt({ user: USER, chat: CHAT, session: "s1", turn: "t1" }, { messages: asked.prompt });
    expect((await h.answer(asked, new WatchedSink(), new AbortController().signal)).status).toBe("released");
    await reads();
    expect((await h.sessions.get(scope))?.turns).toBe(1);
    expect((await h.sessions.list(USER, chat)).sessions.map((one) => one.id)).toContain(session);
    // Nothing RPH asked of the store was refused.
    expect(s.logged.filter((line) => line.message.includes("store") && line.level === "error")).toEqual([]);
  });
}

test("talk threads whose chat's and session's ids no store key could hold as they are, of a chat and of no chat, are talked to, listed, read and closed", async () => {
  const chat = "~no-chat";
  const threads = [
    { user: USER, chat, session: "talk ~1" },
    { user: USER, session: "talk/Café" },
  ] as const;
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER },
    around: renamed({ [chat]: CHAT, "talk ~1": "talk-1", "talk/Café": "talk-2" }),
    answers: [{ pieces: [{ text: "Lit." }] }, { pieces: [{ text: "Begin with the places." }] }],
  }));
  for (const thread of threads) {
    const sink = new WatchedSink();
    await s.harness.talk!(thread, "keeper", "Fixture: a question.", sink);
    expect(sink.finished).toHaveLength(1);
  }
  expect((await s.harness.talks!.list(USER, { chat })).talks.map((one) => one.session)).toEqual(["talk ~1"]);
  expect((await s.harness.talks!.list(USER, { chat: null })).talks.map((one) => one.session)).toEqual(["talk/Café"]);
  for (const thread of threads) {
    expect((await s.harness.talks!.read(thread)).entries.map((entry) => entry.kind)).toEqual(["user", "agent"]);
    expect((await s.harness.talks!.close(thread)).state).toBe("closed");
  }
});
