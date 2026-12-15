// What a host may import from RPH (§13.1, Appendix A): the contract module, which holds types alone;
// `createHarness` from the package's root, with the members of the harness it makes; and the one
// module of pure helpers, `rp-harness/helpers`, which the contract's index names. Each later helper
// joins that module, so a helper offered anywhere else fails here: the package offers no entry of the
// harness's own beyond these, the contract nothing at run time, and the root nothing new.
//
// One entry is no breach of that rule: `rp-harness/pi`, what of Pi a host takes through the harness,
// so that it stands on the Pi the harness pins and never pins a second one. It holds Pi's own code
// alone, re-exported unchanged (`pi-mcp`'s protocol layer, pi-codemode's ranker), nothing of the
// harness's own; so every value it offers is checked here to be the very thing Pi's own package
// exports under that name, and a helper of the harness's offered there fails.

import { expect, test } from "bun:test";
import * as piMcp from "@earendil-works/pi-mcp";
import * as piSearch from "@earendil-works/pi-codemode/discovery";
import * as root from "rp-harness";
import * as contract from "rp-harness/contract";
import * as helpers from "rp-harness/helpers";
import * as pi from "rp-harness/pi";
import type { SettingDef } from "rp-harness/contract";
import manifest from "../../package.json";

/** Whether a value can be changed by whoever holds it: a function is a helper's code; data must be frozen through. */
function frozenThrough(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every(frozenThrough);
}

test("a host finds RPH's helpers in rp-harness/helpers alone: the contract holds types, the root createHarness, and the package offers no other entry for them", () => {
  // The folder host, the rig and the kit are entries of their own, for a second host and for tests; `./pi` is Pi's own code.
  expect(Object.keys(manifest.exports).sort()).toEqual([".", "./contract", "./helpers", "./hosts/folder", "./package.json", "./pi", "./testing/kit", "./testing/rig"]);
  expect(Object.keys(contract)).toEqual([]);
  // The root offers `createHarness` alone besides the contract's types (CONTRACT condition 4).
  expect(Object.keys(root).sort()).toEqual(["createHarness"]);

  // Every helper is pure: a function, or data no host can change under RPH, which reads the same values.
  expect(Object.keys(helpers).length).toBeGreaterThan(0);
  for (const [name, value] of Object.entries(helpers)) expect({ name, pure: typeof value === "function" || frozenThrough(value) }).toEqual({ name, pure: true });
  expect(helpers.SETTINGS.length).toBeGreaterThan(0);
});

test("rp-harness/pi offers Pi's own code alone: each of its values is the very one Pi's own package exports under that name", () => {
  expect(pi.rankDocuments).toBe(piSearch.rankDocuments);
  const offered = Object.entries(pi);
  expect(offered.length).toBeGreaterThan(0);
  for (const [name, value] of offered) {
    const fromPi = Object.hasOwn(piMcp, name) ? (piMcp as Record<string, unknown>)[name] : Object.hasOwn(piSearch, name) ? (piSearch as Record<string, unknown>)[name] : undefined;
    expect({ name, fromPi: fromPi !== undefined && fromPi === value }).toEqual({ name, fromPi: true });
  }
});

test("a setting that takes one of some values is given to a host with what each value is called, as the contract declares a setting", () => {
  const def: SettingDef | undefined = helpers.SETTINGS.find((entry) => entry.key === "calls.cacheWarmWhen");
  expect(def?.values).toEqual({ always: "Always", pays: "Only where it pays" });
});
