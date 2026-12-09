// A standing session's own settings (release 1.2.2's design, section 4: a character's own choice of
// profile), as they were set under `standing.<key>` in a config file, by the session's key as the
// harness keys it (`gm`, `character:<id>`, `ensemble:<slug>`; a key with a colon is written quoted in
// YAML). Declared here for the Settings list and for the agents' files (`file`): no config file is
// read for them (`GROUPS`). A session's profile lives in the agents' `_all/config.yml` now, under
// `session.<key>.profile`, and a piece of that session's work reads it as its run's most particular
// section (`../runs-on.ts`). How it was read, the order of today, is the comparison's reference
// alone (`profiles.ts`).

import { KEY, worded } from "./entry";
import { STANDING_WORDS } from "./standing-words";

/** The levels a session's own setting is read from: the user's own, for every chat, and the chat's. */
const LEVELS = ["global", "chat"] as const;

const OWN = `standing.${KEY}` as const;

export const STANDING = worded(
  {
    profile: { key: `${OWN}.profile`, takes: { type: "text" }, default: null, orNone: true, none: "no profile of its own", perConnection: false, levels: LEVELS, at: `standing.${KEY}.profile`, file: { file: "config.yml", key: `session.${KEY}.profile` } },
  },
  STANDING_WORDS,
);
