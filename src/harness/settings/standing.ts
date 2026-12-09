// A standing session's own settings (release 1.2.2's design, section 4: a character's own choice of
// profile), under `standing.<key>` in a config file, by the session's key as the harness keys it
// (`gm`, `character:<id>`, `ensemble:<slug>`; a key with a colon is written quoted in YAML). Read from
// the global file, for that session in every chat, and from a chat's, for that chat alone.
//
// `standing.<key>.profile` names the profile the session's stretches run on: its nearest row that
// sets a field (the definition's, its lane's, its tier's, `*`) gives that field, over the agent's own
// setting and the profile in force; a field it leaves open is resolved as every agent's is
// (`profiles.ts`). A name no table has is no profile.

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
