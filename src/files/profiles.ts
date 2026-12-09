// Profiles as folders (`4.01-definitions.md`, section 3.2): each a folder of `.profiles/` at the
// user's own level (`<slug>/`, the host's `Layer.folders.profiles`), its name in its `profile.yml`,
// and in it the folders a profile's rows were (`<name>/` an agent's, `_lane.<lane>/`, `_tier.<tier>/`,
// `_all/` every agent's), each with a `config.yml` of `connection`, `model` and `effort`. A row's
// `~` leaves the field open, to the next row. A profile is named by its `profile.yml`'s `name`, or by
// its folder's name where there is none; of two folders that come to one name, the one whose folder
// name sorts first is read and the other said. An agent's folder kept under a name that moved is read
// as the new one's, and where both stand the one under the name it bore last is read and the other
// said, as an agent's own folders are. The setting `profile`, which names the profile in force, is
// read where it was (`settings/profiles.ts`). Pi has no profiles: this is the harness's own.

import type { LayerLevel } from "../contract/index";
import { valueWords } from "../harness/settings/check";
import type { Problem } from "./api";
import { ALL_FOLDER, keptUnderOld, LANE_FOLDER, PROFILE_FILES, readFolderFile, sameName, TIER_FOLDER, type Written } from "./folder";
import { problemAt } from "./header";
import type { Moves } from "./moved";
import type { Tree } from "./tree";

/** The fields a profile's row sets. */
export const PROFILE_FIELDS = ["connection", "model", "effort"] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

/** One row of a profile: its selector as a profile's table wrote it (`*`, `lane:<lane>`, `tier:<tier>`, a definition's name), its `config.yml`, and each field it writes, `~` as null. */
export interface ProfileRow {
  readonly selector: string;
  readonly path: string;
  readonly level: LayerLevel;
  readonly fields: ReadonlyMap<ProfileField, Written>;
}

/** A profile as its folder holds it: its name, its folder's name and path, and its rows by selector. */
export interface ProfileFolder {
  readonly name: string;
  readonly slug: string;
  readonly path: string;
  readonly rows: ReadonlyMap<string, ProfileRow>;
}

/** The selector a profile's folder of rows stands for: `_all` every agent's (`*`), a lane's, a tier's, else an agent's by its name, one that moved read as the new one. */
export function selectorOf(folder: string, moves: Pick<Moves, "definition">): string {
  if (folder === ALL_FOLDER) return "*";
  if (folder.startsWith(LANE_FOLDER)) return `lane:${folder.slice(LANE_FOLDER.length)}`;
  if (folder.startsWith(TIER_FOLDER)) return `tier:${folder.slice(TIER_FOLDER.length)}`;
  return moves.definition(folder);
}

/** What a profile's files are read against: nothing they take names an agent's skill or tool. */
const CONTEXT = { shared: false, skills: { has: () => true }, agents: { has: () => true } } as const;

/** The user's profiles, by name, and what is wrong in their files. */
export async function readProfiles(tree: Tree, moves: Moves): Promise<{ profiles: Map<string, ProfileFolder>; problems: Problem[] }> {
  const problems: Problem[] = [];
  const bySlug = new Map<string, { path: string; yml?: { path: string; level: LayerLevel }; rows: { folder: string; path: string; level: LayerLevel }[] }>();
  for (const one of await tree.profileFiles()) {
    const folderPath = one.path.slice(0, one.path.length - one.rest.length - 1);
    const held = bySlug.get(one.slug) ?? { path: folderPath, rows: [] };
    bySlug.set(one.slug, held);
    if (one.rest === "profile.yml") held.yml = { path: one.path, level: one.level };
    else held.rows.push({ folder: one.rest.slice(0, one.rest.indexOf("/")), path: one.path, level: one.level });
  }
  const profiles = new Map<string, ProfileFolder>();
  for (const slug of [...bySlug.keys()].sort()) {
    const held = bySlug.get(slug)!;
    let name = slug;
    let nameLine: number | undefined;
    if (held.yml !== undefined) {
      const file = await tree.read(held.yml.path);
      if (file !== undefined) {
        const read = readFolderFile(file, "config", { ...CONTEXT, moves }, PROFILE_FILES.profile);
        problems.push(...read.problems);
        const written = read.read.sections.get("")?.keys.get("name");
        if (typeof written?.value === "string") {
          name = written.value;
          nameLine = written.line;
        }
      }
    }
    const first = profiles.get(name);
    if (first !== undefined) {
      problems.push(problemAt(held.yml ?? { path: `${held.path}/`, level: "global" }, nameLine, sameName(held.path, valueWords(name), first.path)));
      continue;
    }
    const rows = new Map<string, ProfileRow>();
    // At one profile, an agent's folder under a name that moved beside one of the name it bears now: the one under the name it bore last is read, and each other is said.
    const rank = (written: string, now: string): number => {
      if (written === now) return 0;
      const at = moves.formerly(now).indexOf(written);
      return at < 0 ? Number.POSITIVE_INFINITY : at + 1;
    };
    const chosen = new Map<string, (typeof held.rows)[number]>();
    for (const row of held.rows) {
      const selector = selectorOf(row.folder, moves);
      const other = chosen.get(selector);
      if (other === undefined) {
        chosen.set(selector, row);
        continue;
      }
      const [read, passed] = rank(row.folder, selector) < rank(other.folder, selector) ? [row, other] : [other, row];
      chosen.set(selector, read);
      problems.push(problemAt({ path: passed.path, level: passed.level }, undefined, keptUnderOld(passed.path, passed.folder, selector, read.path)));
    }
    for (const [selector, row] of chosen) {
      const file = await tree.read(row.path);
      if (file === undefined) continue;
      const read = readFolderFile(file, "config", { ...CONTEXT, moves }, PROFILE_FILES.config);
      problems.push(...read.problems);
      const fields = new Map<ProfileField, Written>();
      for (const field of PROFILE_FIELDS) {
        const written = read.read.sections.get("")?.keys.get(field);
        if (written !== undefined) fields.set(field, written);
      }
      rows.set(selector, { selector, path: row.path, level: row.level, fields });
    }
    profiles.set(name, { name, slug, path: held.path, rows });
  }
  return { profiles, problems };
}

/** The value of `field` in the nearest row of `profile` that sets it (the definition's, its lane's, its tier's, every agent's), with that row; a row's `~` leaves it to the next. */
export function profileRow(profile: ProfileFolder, field: ProfileField, of: { readonly name?: string; readonly lane?: string; readonly tier?: string }): { value: string; row: ProfileRow; line: number | undefined } | undefined {
  const selectors = [of.name, of.lane === undefined ? undefined : `lane:${of.lane}`, of.tier === undefined ? undefined : `tier:${of.tier}`, "*"];
  for (const selector of selectors) {
    if (selector === undefined) continue;
    const row = profile.rows.get(selector);
    const written = row?.fields.get(field);
    if (row !== undefined && typeof written?.value === "string") return { value: written.value, row, line: written.line };
  }
  return undefined;
}
