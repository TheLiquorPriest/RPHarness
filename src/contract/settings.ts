// The settings a host shows and edits (§5.4 "Config": "The Settings page edits them as forms"; §14;
// Appendix D.1), each declared once by the code that reads it, as a config file writes it. RPH's own
// list is `SETTINGS` in `rp-harness/helpers`; a host declares its own the same way, and both read a
// scope's config files merged by one rule (`MergeLevels`), so a page shows what the readers read.

import type { LayerLevel } from "./files";
import type { JsonObject, JsonValue } from "./json";

/**
 * What a level may set a setting to. A bound here is one no value past has any meaning (a count below
 * zero, a share of one above it, a place none can take); every other is `SettingDef.advice`, a line
 * the page shows while the value is past it, and the value is taken (§2.1 point 5: no hard cap).
 */
export type SettingTakes =
  /** A whole number, at least `least`, and at most `most` where it has one. */
  | { readonly type: "whole"; readonly least: number; readonly most?: number }
  /** A number, at least `least` where it has one, and at most `most` where it has one. */
  | { readonly type: "number"; readonly least?: number; readonly most?: number }
  /** One of `values`. */
  | { readonly type: "oneOf"; readonly values: readonly string[] }
  /** True or false. */
  | { readonly type: "yesNo" }
  /** A line of text that is not blank, read without the space at its ends. */
  | { readonly type: "text" }
  /** A list of names; as read, an item that is not a name (not text, or blank) is passed over, and written, refused. */
  | { readonly type: "texts" }
  /**
   * A mapping of names, each to one of `values` (`{ "*": listed, combat: always }`). Levels merge it
   * as they merge every mapping, name by name, so the nearest level that names a name decides it. As
   * read, an entry whose name is blank or whose value is none of `values` is passed over and the rest
   * read; written, the mapping is refused.
   */
  | { readonly type: "choices"; readonly values: readonly string[] };

/** A line the Settings page shows beside a setting's control while its value is below `below` or above `above` (one of them); the value is taken either way. */
export interface SettingAdvice {
  readonly below?: number;
  readonly above?: number;
  /** Words for the owner, never sent to a model. */
  readonly says: string;
}

/** A setting as the code that reads it declares it: what a page needs to show it, to check a value before writing it, and to say what it is for. */
export interface SettingDef {
  /**
   * The key as a config file writes it, dotted (`limits.turn.calls`), with a named part where a file chooses the name: `<connection>` where a setting set per connection names its connection, `<definition>` where a setting set per agent definition names the definition (`agents.<definition>.sampling.temperature`), `<profile>` where a setting set per profile names the profile, `<selector>` what a profile's row is for: a definition's name, `lane:<lane>`, `tier:<tier>` or `*`, `<key>` where a setting set for each standing session names the session by its key (`standing.<key>.profile`; `gm`, `character:<id>`, `ensemble:<slug>`), and `<tool>` where a setting set per tool names the tool (`results.door.<tool>`). A key may hold two named parts, `<profile>` then `<selector>` (`profiles.<profile>.<selector>.effort`).
   * A time or a size ends with its unit (`Ms`, `Seconds`, `Minutes`, `Hours`, `Days`, `Bytes`, `KiB`, `MiB`, `Chars`, `Tokens`, `Words`, `Lines`, `Feet`; under `limits` the last part is the unit itself: `limits.turn.seconds`), which a page shows beside it; a count names what it counts.
   */
  readonly key: string;
  readonly takes: SettingTakes;
  /** Lines the page shows while the value is past a point beyond which it still has a meaning, but one to know of: the value is taken. */
  readonly advice?: readonly SettingAdvice[];
  /** What holds where no level sets it, as a config file writes it: null for nothing, whose meaning `unset` gives where it has one, else `none`. */
  readonly default: JsonValue;
  /**
   * For a key with one named part: the value shipped for some names, apart from `default`, which
   * holds for every other name (`results.door.skill_load: ~`). A value a level sets for a name stands
   * over its shipped value, as over any default.
   */
  readonly defaults?: Readonly<Record<string, JsonValue>>;
  /** What no value means, in a page's words, where the default is null or `~` may be set: "no limit". */
  readonly none?: string;
  /**
   * What holds where no level sets it, in a page's words, where that is not what `~` means: a setting
   * per agent definition stands over its header (`agents.<definition>.limits.calls`), so unset it is
   * "as its definition says", and `~` set at a level is `none` ("no limit"). Absent: unset is the default.
   */
  readonly unset?: string;
  /** A level may set `~` (null), which means what `none` says: a limit lifted. */
  readonly orNone?: true;
  /** Set for one connection at a time, named by its name or its id where the key has `<connection>`. */
  readonly perConnection: boolean;
  /** The key above it may hold this value in place of a mapping (`hold: true` for `hold: { on: true }`), the mapping's other keys then at their defaults. A host's list may mark a setting so; RPH's own writes none short. */
  readonly short?: true;
  /** The levels it is read from; absent, every level that has a config file. */
  readonly levels?: readonly LayerLevel[];
  /** What the Settings page calls it. Words for the owner, never sent to a model; every setting RPH lists has them. */
  readonly name?: string;
  /** One line on what it is for, on the Settings page. Words for the owner, never sent to a model; every setting RPH lists has them. */
  readonly about?: string;
  /** For one that takes one of some values (`oneOf`), what the Settings page calls each value that has words of its own, by the value as a config file writes it; a value without is shown as written. Words for the owner, never sent to a model. */
  readonly values?: Readonly<Record<string, string>>;
  /**
   * Where the setting now lives, for one that is a key of an agent's files or of a profile's folder
   * (`4.01-definitions.md`, sections 6 and 8.1): no config file's value of it is read. `file` is the
   * file of the agent's folder (its own, or `_all` for a session's) that holds it at the level a page
   * writes it at, or `profile` for a row of a profile's folder (`<folder>/config.yml` under
   * `.profiles/<slug>/`); `key` is its path in that file, a section's included, with the key's named
   * part where it names one (`limits.calls`, `as.job.profile`, `session.<key>.profile`, `sizes.tellTokens`).
   */
  readonly file?: { readonly file: "agent.yml" | "config.yml" | "skills.yml" | "context.yml" | "profile"; readonly key: string };
}

/**
 * The merge of levels (§5.2: general first, specific last, nearer wins). A scope's config files are
 * read farthest first and merged two at a time: where both levels hold a mapping at a key, the two are
 * merged key by key; anything else the nearer level holds there (a value, a list, `~`) replaces what
 * the farther one held, whole. RPH reads every setting from the config this makes, and
 * `mergedConfig` in `rp-harness/helpers` is it, so a host reading the same files reads what RPH reads.
 */
export type MergeLevels = (far: JsonObject, near: JsonObject) => JsonObject;
