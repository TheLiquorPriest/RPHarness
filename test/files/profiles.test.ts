// Profiles as folders (`4.01-definitions.md`, section 3.2): each a folder of `.profiles/` at the
// user's own level, named by its `profile.yml` or by its folder, its rows the folders an agent's,
// a lane's, a tier's and every agent's `config.yml`, read nearest first, a row's `~` open; two of
// one name, and a key a row does not take, said; an agent's folder under a name that moved read as
// the new one's. The profiles, agents and connections are invented.

import { afterEach, expect, test } from "bun:test";
import { loadGuidance } from "../../src/files/index";
import { profileRow } from "../../src/files/profiles";
import type { Bench } from "./support";
import { bench, scope } from "./support";

let b: Bench | undefined;
afterEach(async () => {
  await b?.close();
  b = undefined;
});

/** Each problem under the profiles' folder: its file, its line and its words. */
function said(problems: readonly { path: string; line?: number; message: string }[]): [string, number | undefined, string][] {
  return problems.filter((one) => one.path.startsWith("@global/.profiles/")).map((one): [string, number | undefined, string] => [one.path, one.line, one.message]);
}

test("a profile is a folder named by its profile.yml, its rows read nearest first (the agent's, its lane's, its tier's, every agent's), a row's ~ open to the next", async () => {
  b = await bench({
    global: {
      ".profiles/quiet/profile.yml": 'name: "Quiet nights"\n',
      ".profiles/quiet/scribe/config.yml": 'effort: "high"\nmodel: ~\n',
      ".profiles/quiet/_lane.watch/config.yml": 'model: "lane-model"\n',
      ".profiles/quiet/_tier.deck/config.yml": 'connection: "Lantern"\n',
      ".profiles/quiet/_all/config.yml": 'connection: "Tide"\nmodel: "tide-large"\neffort: "low"\n',
    },
  });
  const g = loadGuidance(b.host.files, scope);
  const profiles = await g.profiles();
  expect([...profiles.keys()]).toEqual(["Quiet nights"]);
  const quiet = profiles.get("Quiet nights")!;
  expect([quiet.slug, quiet.path, [...quiet.rows.keys()].sort()]).toEqual(["quiet", "@global/.profiles/quiet", ["*", "lane:watch", "scribe", "tier:deck"]]);
  const of = { name: "scribe", lane: "watch", tier: "deck" };
  const field = (name: "connection" | "model" | "effort", who: typeof of | { name: string }) => {
    const found = profileRow(quiet, name, who);
    return found === undefined ? undefined : [found.value, found.row.selector, found.line];
  };
  expect(field("effort", of)).toEqual(["high", "scribe", 1]);
  // The agent's row leaves the model open with ~: its lane's gives it.
  expect(field("model", of)).toEqual(["lane-model", "lane:watch", 1]);
  expect(field("connection", of)).toEqual(["Lantern", "tier:deck", 1]);
  // An agent of no lane or tier is selected by none of those rows.
  expect(field("connection", { name: "pilot" })).toEqual(["Tide", "*", 1]);
  expect(field("model", { name: "pilot" })).toEqual(["tide-large", "*", 2]);
  expect(said(await g.problems())).toEqual([]);
});

test("a profile with no profile.yml, or no name in it, is named by its folder, and a name that is no text is said; of two of one name the folder that sorts first is read and the other said", async () => {
  b = await bench({
    global: {
      ".profiles/bare/_all/config.yml": 'effort: "low"\n',
      ".profiles/blank/profile.yml": "name: ~\n",
      ".profiles/blank/_all/config.yml": 'effort: "medium"\n',
      ".profiles/numbered/profile.yml": "name: 5\n",
      ".profiles/numbered/_all/config.yml": 'effort: "high"\n',
      ".profiles/quiet-a/profile.yml": 'name: "Quiet"\n',
      ".profiles/quiet-a/_all/config.yml": 'effort: "minimal"\n',
      ".profiles/quiet-b/profile.yml": '# the second\nname: "Quiet"\n',
      ".profiles/quiet-b/_all/config.yml": 'effort: "max"\n',
      ".profiles/zz-quiet/_all/config.yml": 'effort: "xhigh"\n',
      ".profiles/quiet/profile.yml": 'name: "zz-quiet"\n',
    },
  });
  const g = loadGuidance(b.host.files, scope);
  const profiles = await g.profiles();
  expect([...profiles.keys()].sort()).toEqual(["Quiet", "bare", "blank", "numbered", "zz-quiet"]);
  expect(profiles.get("Quiet")?.slug).toBe("quiet-a");
  // `quiet` names itself zz-quiet and sorts before the folder zz-quiet, so it is the one read.
  expect(profiles.get("zz-quiet")?.slug).toBe("quiet");
  expect(said(await g.problems()).sort()).toEqual([
    ["@global/.profiles/numbered/profile.yml", 1, "`name` is one name, as a quoted word, or `~`; 5 is not, so it is left out."],
    ["@global/.profiles/quiet-b/profile.yml", 2, '`@global/.profiles/quiet-b` is named "Quiet", as `@global/.profiles/quiet-a` is. `@global/.profiles/quiet-a` is the one read, and this one is not.'],
    ["@global/.profiles/zz-quiet/", undefined, '`@global/.profiles/zz-quiet` is named "zz-quiet", as `@global/.profiles/quiet` is. `@global/.profiles/quiet` is the one read, and this one is not.'],
  ]);
});

test("a row's config.yml takes connection, model and effort alone: a section or any other key is a key it does not take, and a value a row's field does not take is said and left out", async () => {
  b = await bench({
    global: {
      ".profiles/loud/_all/config.yml": 'effort: "loud"\nmodel: "loud-model"\nas:\n  job:\n    effort: "low"\ntemperature: 0.4\n',
    },
  });
  const g = loadGuidance(b.host.files, scope);
  const loud = (await g.profiles()).get("loud")!;
  expect([...(loud.rows.get("*")?.fields.keys() ?? [])]).toEqual(["model"]);
  expect(said(await g.problems()).sort()).toEqual([
    ["@global/.profiles/loud/_all/config.yml", 1, '`effort` is one of "off", "minimal", "low", "medium", "high", "xhigh" or "max", as a quoted word; "loud" is not, so it is left out.'],
    ["@global/.profiles/loud/_all/config.yml", 3, "`as` is no key of `config.yml`: at its top it takes `connection`, `model` and `effort`. It is left out."],
    ["@global/.profiles/loud/_all/config.yml", 6, "`temperature` is no key of `config.yml`: at its top it takes `connection`, `model` and `effort`. It is left out."],
  ]);
});

test("an agent's row kept under a name that moved is the new name's, and where both stand the one under the new name is read and the other said", async () => {
  b = await bench({
    global: {
      ".profiles/quiet/author-assistant/config.yml": 'effort: "low"\n',
      ".profiles/night/author-assistant/config.yml": 'effort: "low"\n',
      ".profiles/night/co-writer/config.yml": 'effort: "high"\n',
    },
  });
  const g = loadGuidance({ ...b.host.files, moved: async () => ({ definitions: { "author-assistant": "co-writer" } }) }, scope);
  const profiles = await g.profiles();
  expect(profileRow(profiles.get("quiet")!, "effort", { name: "co-writer" })?.value).toBe("low");
  expect(profileRow(profiles.get("night")!, "effort", { name: "co-writer" })?.value).toBe("high");
  expect(said(await g.problems())).toEqual([
    ["@global/.profiles/night/author-assistant/config.yml", undefined, "`@global/.profiles/night/author-assistant/config.yml` is kept under author-assistant, which is co-writer now, and `@global/.profiles/night/co-writer/config.yml` stands at the same level. This one is not read."],
  ]);
});
