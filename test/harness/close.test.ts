// A closed harness writes nothing more: a host closes it before it stops, moves or deletes a chat's
// data, so once `close()` has resolved, every stretch of a standing session under way has been left
// as a close leaves work (its run parked in its database, as a restart leaves it, found `cut` by the
// next open), every write it began has landed, and nothing waits to write later. Here the host's
// folder is taken away the moment the close resolves; it must stay gone, and what was kept of it,
// opened by a second harness, must be whole. Every text is invented.

import { afterEach, expect, test } from "bun:test";
import { cpSync, existsSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Environment } from "../../src/contract/index";
import { CHAT, gate, request, type Stage, stageAt, USER } from "./support";

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: []\n---\nFixture GM: rule on what you are asked.\n";
const WATCH = "---\nname: watch\ndescription: Fixture watch.\nmodel: default\nstanding: true\ntools: []\n---\nFixture watch: keep an eye on the harbor.\n";
const FILES = { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/watch.md": WATCH };

const made: string[] = [];
const open: Stage[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.host.close().catch(() => undefined);
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "rph-close-"));
  made.push(dir);
  return dir;
}

/** The event loop given its turns, timers and file I/O included: whatever a closed harness still had going would write meanwhile. What is looked for is that nothing happens, so there is no event to await; the wait is real time because file writes land in real time. */
async function turns(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Bun.sleep(5);
}

/**
 * The host's ports a harness writes through, each call made once `look.closed` says so noted by its
 * port and method; while `look.slow` is set, a transcript's write waits for it, as a slow disk would
 * hold it: what a run's end waits for, and the close of a harness must wait for that end.
 */
function watched(env: Environment, look: { closed: boolean; slow?: Promise<void> }, after: string[]): Environment {
  const watch = <T extends object>(name: string, port: T): T =>
    new Proxy(port, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (look.closed) after.push(`${name}.${String(key)}`);
          if (name === "files" && key === "write" && look.slow !== undefined && String(args[1]).includes("/transcripts/")) return look.slow.then(() => value.apply(target, args));
          return value.apply(target, args);
        };
      },
    });
  return { ...env, store: watch("store", env.store), files: watch("files", env.files), events: watch("events", env.events), trace: watch("trace", env.trace) };
}

test("close waits for an accepted part write and seals the host's saved handles before the next press", async () => {
  const writing = gate();
  const disk = gate();
  const order: string[] = [];
  const s = await stageAt(await folder(), {
    durable: true,
    answers: [],
    around: (env) => ({
      ...env,
      store: {
        ...env.store,
        set: async (scope, key, value) => {
          if (key.startsWith("parts/fields/") && !writing.isOpen) {
            writing.open();
            await disk.opened;
          }
          await env.store.set(scope, key, value);
          if (key.startsWith("parts/fields/")) order.push("written");
        },
      },
    }),
  });
  open.push(s);
  const { parts, models, external, live, rules, definitions, promptMap, watches } = s.harness;
  const { scope } = request("t1");
  const keep = parts.keep;
  const model = models.signIn(USER);
  const server = external.signIn(USER);
  expect(await live.pauseTurn(USER, CHAT, "t1")).toBe(true);
  const accepted = keep(scope, "prompt", "sample", { count: 1 });
  await writing.opened;
  const close = s.harness.close().then(() => order.push("closed"));
  const refused = (entry: string, result: Promise<unknown>) => expect(result).rejects.toMatchObject({ code: "harness_closed", entry });
  try {
    await refused("parts.keep", keep(scope, "prompt", "sample", { count: 2 }));
    await refused("models.setDefault", models.setDefault(USER, null));
    await refused("models.signIn.cancel", model.cancel("flow"));
    await refused("external.signIn.cancel", server.cancel("flow"));
    await refused("rules.switch", rules.switch(scope, "sample", true, "chat"));
    await refused("rules.test", rules.test(scope, "sample", "t1"));
    await refused("definitions.apply", definitions.apply(scope));
    await refused("promptMap.edit", promptMap.edit(scope, { edit: "rename", marker: "a", to: "b" }, { id: "a", definition: "chief" }));
    await refused("watches.watchTrace", watches.watchTrace({ user: USER }, () => {}));
    expect(await live.letGoTurn(USER, CHAT, "t1")).toBe(false);
    expect(await live.pauseTurn(USER, CHAT, "t2")).toBe(false);
    expect(await parts.lastFields(scope, "prompt", "sample")).toBeUndefined();
    expect(order).toEqual([]);
  } finally {
    disk.open();
    await Promise.all([accepted, close]);
  }
  expect(order).toEqual(["written", "closed"]);
  expect(await parts.lastFields(scope, "prompt", "sample")).toEqual({ count: 1 });
  await refused("models.signIn.cancel", models.signIn(USER).cancel("later"));
  expect(s.model.requests).toHaveLength(0);
});

test("once close resolves nothing of the harness writes again: a stretch under way is left as a restart leaves it, one that just ended is wholly ended, and a harness opened on the kept data finds every record whole", async () => {
  const dir = await folder();
  const kept = await folder();
  const held = gate();
  const disk = gate();
  const look: { closed: boolean; slow?: Promise<void> } = { closed: false };
  const after: string[] = [];
  const s = await stageAt(dir, {
    durable: true,
    around: (env) => watched(env, look, after),
    files: FILES,
    answers: [
      { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: rule on the jump to the far ledge.", wait: true }, id: "s-1" }] },
      { pieces: [{ text: "Fixture ruling: the jump fails." }] },
      { pieces: [{ text: "<reply>She falls short of the far ledge.</reply>" }] },
      { pieces: [{ hold: held }, { text: "Fixture watch: never reached." }] },
      { pieces: [{ text: "Fixture ruling: the harbor is quiet." }] },
    ],
  });
  open.push(s);
  const stretchRuns = () => s.trace.of("run_started").filter((record) => record.event.run === "stretch");

  // A stretch that answered a waiting say.
  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "She falls short of the far ledge." });
  // Every stretch is a run of its own, the one the turn's say woke among them: the owner's are counted from here.
  const before = stretchRuns().length;

  // The owner's word between turns to the watch: a stretch of its own, under way at the close, with a payload waiting for it.
  expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words: keep an eye on the harbor.")).toBe("woken");
  await s.trace.seen(() => stretchRuns().length === before + 1);
  const watching = stretchRuns()[before]!.run;
  await s.trace.seen((record) => record.run === watching && record.event.kind === "call_started");
  expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture payload: a gull on the rail.", { wake: false })).toBe("inbox");

  // A payload nobody waited for, then the owner's word to the GM: a stretch of its own that takes both, and ends just before the close, its transcript still being written.
  look.slow = disk.opened;
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture payload: the ledge crumbles at dawn.", { wake: false })).toBe("inbox");
  expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: look at the harbor.")).toBe("woken");
  await s.trace.seen(() => stretchRuns().length === before + 2);
  const ruling = stretchRuns()[before + 1]!.run;
  await s.trace.seen((record) => record.run === ruling && record.event.kind === "run_ended");

  // The host takes the chat's data away the moment the close resolves, before the event loop takes another turn.
  let logged = 0;
  const closing = s.harness.close().then(() => {
    look.closed = true;
    logged = s.logged.length;
    cpSync(dir, kept, { recursive: true });
    rmSync(dir, { recursive: true, force: true });
  });
  // The disk catches up while the close waits for what was being written, or once it has resolved without.
  await Promise.race([closing, turns()]);
  disk.open();
  await closing;
  await turns();
  expect(after).toEqual([]);
  expect(existsSync(dir)).toBe(false);
  expect(s.logged.slice(logged)).toEqual([]);
  expect(held.isOpen).toBe(false);

  const again = await stageAt(kept, { durable: true, files: FILES, answers: [] });
  open.push(again);
  const views = await again.harness.sessions.standing(USER, CHAT);
  expect(views.find((view) => view.key === "gm")).toMatchObject({ stretches: 2, state: "idle", waiting: { words: 0, payloads: 0 }, last: { turn: "t1", status: "done", words: "Fixture ruling: the harbor is quiet." } });
  expect(views.find((view) => view.key === "watch")).toMatchObject({ stretches: 1, state: "idle", waiting: { words: 0, payloads: 1 }, last: { turn: "t1", status: "cut" } });
  expect((await again.harness.sessions.stretches(USER, CHAT, "t1")).map((stretch) => [stretch.key, stretch.status]).sort()).toEqual([
    ["gm", "done"],
    ["gm", "done"],
    ["watch", "cut"],
  ]);
  await again.harness.close();
});
