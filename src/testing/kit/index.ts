// The contract kit (§13.1, §18.1 row 0.7): `bun:test` cases any host's environment must pass. A
// host's suite calls `runContractKit` with a factory that makes the whole host over an empty folder,
// holding the kit's seed; the lead runs it in both suites (§18.2). A host whose ports are built
// apart (each by its own lane) runs one area at a time against the one port it needs, with
// `runKitPart`; the cases that need two ports at once run only for a whole host. The parts that
// play the harness over a whole host (`standing`, `say`, `windows`, `approvals`, `waits`, `start`) run with the areas, or one at a
// time with `runKitPlay`, each case on a host of its own over the play seed; the host declares what
// it gives of the optional ports they need (`KitGives`), and a case that needs one it does not give
// is not asked, and says so. `runKitEnv` holds the environment of Pi's a host's files stand on to
// Pi Durable's own conformance suite for an environment.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { registerEnvConformance } from "@earendil-works/pi-durable/testing";
import type { Environment } from "../../contract/index";
import { approvalCases } from "./approvals";
import { chatCases, loreCases } from "./chat";
import type { KitArea, KitContext, KitFactory, KitHost, KitPartFactory, KitPorts } from "./context";
import { KIT_AREAS } from "./context";
import { factCases, toolCases } from "./facts";
import { durableCases } from "./durable";
import { fileCases } from "./files";
import { modelCases, secretCases } from "./models";
import { gaveCases, type KitGives } from "./play";
import { promptCases } from "./prompt";
import { sayCases } from "./say";
import { KIT_SEED } from "./seed";
import { startCases } from "./start";
import { standingCases } from "./standing";
import { storeCases, traceCases } from "./store";
import { waitsCases } from "./waits";
import { windowCases } from "./windows";

export type { KitArea, KitFactory, KitHost, KitPartFactory, KitPlays, KitPorts } from "./context";
export { KIT_AREAS } from "./context";
export { KIT_AGENT } from "./files";
export { BASE_TOOL_NAMES, factProblems } from "./facts";
export { KIT_CAST, KIT_DEFINITIONS, kitPlaySeed, type KitApprovals, type KitGives } from "./play";
export { schemaProblems } from "./schema";
export type { KitFile, KitMessage, KitPrompt, KitPromptMessage, KitSeed } from "./seed";
export { KIT_SEED } from "./seed";

/** The parts that play the harness over a whole host, in the order a whole host runs them. */
export const KIT_PLAY_PARTS = ["standing", "say", "windows", "approvals", "waits", "start"] as const;

export type KitPlayPart = (typeof KIT_PLAY_PARTS)[number];

/** Each area's cases, by the port it runs against. */
const AREA_CASES: { [A in KitArea]: (ctx: KitContext<A>) => void } = {
  files: fileCases,
  chat: chatCases,
  lore: loreCases,
  prompt: promptCases,
  facts: factCases,
  tools: toolCases,
  store: storeCases,
  trace: traceCases,
  models: modelCases,
  durable: durableCases,
};

/** Each part's cases that play the harness, over a whole host made for each case. */
const PLAY_CASES: Record<KitPlayPart, (make: KitFactory, gives: KitGives) => void> = {
  standing: standingCases,
  say: sayCases,
  windows: windowCases,
  approvals: approvalCases,
  waits: waitsCases,
  start: startCases,
};

/** The ports of a whole host that the areas run against. */
function portsOf(env: Environment): Pick<Environment, KitArea> {
  return { files: env.files, chat: env.chat, lore: env.lore, prompt: env.prompt, facts: env.facts, tools: env.tools, store: env.store, trace: env.trace, models: env.models, ...(env.durable !== undefined ? { durable: env.durable } : {}) };
}

/**
 * Registers every area's cases for one whole host, under `name`, and every part that plays the
 * harness over it. Each run makes the host over a new folder, and removes the folder after. `gives`:
 * the optional ports the host gives for the parts that play the harness; none where absent.
 */
export function runContractKit(name: string, make: KitFactory, gives: KitGives = {}): void {
  describe(`contract kit: ${name}`, () => {
    let host: KitHost | undefined;
    const reopen: KitPartFactory<KitArea> = async (seed, place) => {
      const again = await make(seed, place);
      return { ...portsOf(again.env), close: () => again.close() };
    };
    const ctx = { seed: KIT_SEED, scope: KIT_SEED.scope, make: reopen, gives } as KitContext<KitArea>;

    beforeAll(async () => {
      const place = await mkdtemp(join(tmpdir(), "rph-kit-"));
      try {
        host = await make(KIT_SEED, place);
        ctx.place = place;
        ctx.env = host.env;
      } catch (error) {
        await rm(place, { recursive: true, force: true });
        throw error;
      }
    });

    afterAll(async () => {
      try {
        await host?.close();
      } finally {
        if (ctx.place !== undefined) await rm(ctx.place, { recursive: true, force: true });
      }
    });

    for (const area of KIT_AREAS) describe(area, () => AREA_CASES[area](ctx));
    describe("models and files", () => secretCases(ctx));
    describe("what the host gives", () => gaveCases(make, gives));
    for (const part of KIT_PLAY_PARTS) describe(part, () => PLAY_CASES[part](make, gives));
  });
}

/**
 * Registers one area's cases, under `name`, against the one port it runs against: `make` gives
 * that port (`{ lore: LorePort, close }` for `lore`) over a new folder holding the seed, and the
 * folder is removed after. `gives`: the optional ports of its own the port gives (`carried` for the
 * files' area); none where absent.
 */
export function runKitPart<A extends KitArea>(name: string, area: A, make: KitPartFactory<A>, gives: KitGives = {}): void {
  describe(`contract kit: ${name}`, () => {
    let ports: KitPorts<A> | undefined;
    const ctx = { seed: KIT_SEED, scope: KIT_SEED.scope, make, gives } as KitContext<A>;

    beforeAll(async () => {
      const place = await mkdtemp(join(tmpdir(), "rph-kit-"));
      try {
        ports = await make(KIT_SEED, place);
        ctx.place = place;
        ctx.env = ports;
      } catch (error) {
        await rm(place, { recursive: true, force: true });
        throw error;
      }
    });

    afterAll(async () => {
      try {
        await ports?.close();
      } finally {
        if (ctx.place !== undefined) await rm(ctx.place, { recursive: true, force: true });
      }
    });

    describe(area, () => AREA_CASES[area](ctx));
  });
}

/**
 * Registers one part that plays the harness, under `name`, over a whole host: `make` makes it over a
 * new folder holding the seed it is given (the play seed, `kitPlaySeed`), once for each case, and
 * the folder is removed after. `gives`: what the host gives of the optional ports the part needs;
 * the case that checks it runs with the part.
 */
export function runKitPlay(name: string, part: KitPlayPart, make: KitFactory, gives: KitGives = {}): void {
  describe(`contract kit: ${name}`, () => {
    describe("what the host gives", () => gaveCases(make, gives));
    describe(part, () => PLAY_CASES[part](make, gives));
  });
}

/**
 * Registers Pi Durable's conformance cases for an environment (`registerEnvConformance`), under
 * `name`, on the environment a host's files stand on (the folder host's: `machineEnv`): `make` gives
 * one whose commands run, and whose relative paths resolve, in `cwd`, a fresh empty folder for each
 * case, removed after. `listFiles`: the environment has Pi's optional `listFiles`, which the suite
 * then checks too; `NodeExecutionEnv` has none.
 */
export function runKitEnv(name: string, make: (cwd: string) => ExecutionEnv | Promise<ExecutionEnv>, options: { listFiles?: boolean } = {}): void {
  registerEnvConformance(
    { describe, expect, it },
    `contract kit: ${name}: Pi's environment its files stand on`,
    async (use) => {
      const cwd = await mkdtemp(join(tmpdir(), "rph-kit-env-"));
      try {
        await use(await make(cwd));
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
    options,
  );
}
