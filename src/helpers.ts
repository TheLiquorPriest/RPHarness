// The one module of pure helpers a host may import from RPH, as `rp-harness/helpers` (§13.1, Appendix
// A): beside the contract's types and `createHarness`, the values and functions by which a host agrees
// with RPH without reaching into it. Each is data that does not change or a function that reads only
// what it is given. Nothing else of RPH's is a host's to import.
//
// - `SETTINGS`: every setting RPH reads, as a config file writes it, with its name and what it is for
//   (§5.4 "Config", §14), so a host's Settings page shows and edits exactly those, and a setting RPH
//   adds reaches the page with nothing copied by hand.
// - `mergedConfig`: the merge of levels RPH reads every setting by (the contract's `MergeLevels`), so
//   a host reading the same config files reads what RPH reads.
// - `checkSettingValue`: the one check of a value against what a setting takes, which RPH's reader
//   passes every value a config file sets through, so a host's Settings page takes and refuses
//   exactly the values RPH reads and passes over, and says why in RPH's words; given the names a key
//   is set under (a connection's, or a profile's and its row's for `profiles.<profile>.<selector>.*`),
//   it names the key as the file writes it.
// - `parseDefinition` and `DEFINITION_FIELDS`: the reader of an agent definition's file and the
//   fields its header has (§5.4, C8), so a host that writes or imports a definition (the migration's
//   imported agents) reads its header exactly as RPH does.
// - `OWNER_ONLY`: the members of the harness's API that only the owner's own presses may call
//   (`jobs.start`, `live.pause`, ...), which both repositories' call-site tests read, so a member
//   renamed in the contract or called by anything but a press fails them loudly (C-24).
// - `placeOf`: the form of the place a connection's key and headers' values were given for (its
//   provider, its address's origin and path, and the settings its key setup asks beside the key
//   that the address does not hold), so a host that writes keys for the layer (the migration)
//   writes their places as the layer records them (C22, R-53).
// - `runPattern`: the one pattern facility (R-55): a pattern's first match in a text, run where it
//   is stopped after the time given, so a host's own searches (RPE's grep) never refuse a pattern
//   for being slow and never stall its process.
// - `renderTemplate`: the one template renderer (R-44), with which RPH renders every shipped part, so
//   a host's own texts (an engine's answers, a world state's layout) lay out exactly as RPH's do;
//   `templateOf` reads a text once and renders it with one set of fields after another, the same
//   renders, for a host that words many lines by one text.
// - `SHIPPED_GUIDANCE`: where RPH's shipped files are, fixed where the package is installed, for a
//   host to serve through its own file port as the lowest level.
// - `keptLoreFile`: the name of the file in a session's cache folder that holds a lore entry's text
//   as RPH keeps it (series 1.2's plan, its section 6.2), so a host that lists the scene's lore names
//   the file of each entry's text without reading RPH's session file.
// - `ownName`, `wordingOf` and `mergedLineSet`: the one rule of a definition's own wording (series
//   1.2.1's design of agents, item 6), by which `Guidance.as` reads: the name its own file of a part
//   goes by (`<definition>/<name>`), whether its agents are worded by the general file, its own
//   whole, or its own lines over the general ones, and that merge, so a host's own reader of its
//   texts gives a definition's agents what RPH would.
// - `firstOff` and `FIRST_MARK`: the mark of a definition's `given:` item given on a standing
//   session's first stretch alone (`first:<item>`), and the item's name without it, so a host that
//   lists what a definition is given names each item as RPH finds it; `marksOff` and `AT_HAND_MARK`:
//   the mark of an item given at hand (`at-hand:<item>`, alone or after `first:`), and the item's
//   name with neither mark, as RPH finds it.
// - `machineEnv` and `hostDisk`: the environment of this machine (Pi Durable's `NodeExecutionEnv`) and what
//   a host's ports do on the disk through any environment of Pi's (a path walked with no link followed, a
//   file read, and read only where it is the file a look found (`opened`, `sameFile`), a whole file
//   replaced so that no reader meets half of it, a file's changes made in the order they were asked
//   (`one`, `inOrder`, `Place`, `Turn`), a mode set, a watch), with Pi's file types, so that every host's file port stands on Pi's environment as the folder
//   host's does, and moves to another machine with the environment it is given.
// - `movesOf`: the one reader of a table of names that moved (`FilesPort.moved`), each name followed
//   to its end and a circle moving none of its names, so a host that keeps what is kept under an old
//   name (an agent's own folder, `Places.own`) finds it under the names RPH reads as that one.
// - `HarnessClosed`: the error (its `code` `harness_closed`) a harness answers once its close began,
//   to an entry of the host's that would start or change work and to a read of a session's
//   database after the close, so a host tells a refusal of a closing harness from any other failure.
// - `readList`: the one reading of a list given as text (`4.01-means.md` §5.7), by which the harness
//   reads every tool's declared lists before Pi checks a call, so a host reads an argument its tool
//   leaves unchecked exactly as the harness reads a declared one: a list as it is, the JSON text of a
//   list as that list, and anything else as no list.

export { mergedConfig, SETTINGS } from "./harness/settings";
export { checkSettingValue } from "./harness/settings/check";
export { DEFINITION_FIELDS } from "./files/api";
export { parseDefinition } from "./files/definitions";
export { OWNER_ONLY } from "./owner";
export { SeatBehind, SeatCopyFailed, SeatHeld, SeatMigrationRefused } from "./durable/sqlite";
export { placeOf } from "./model/place";
export { runPattern, type PatternRun } from "./files/pattern";
export { renderTemplate, templateOf, type TemplateRender } from "./files/template";
export { SHIPPED_GUIDANCE } from "./harness/shipped";
export { keptLoreFile } from "./sessions/cache";
export { mergedLineSet, ownName, wordingOf, type LinesOf, type Wording, type WordedPart } from "./files/worded";
export { AT_HAND_MARK, FIRST_MARK, firstOff, marksOff } from "./agents/attachments";
export { type Moves, movesOf } from "./files/moved";
export { type ExecutionEnv, type FileChange, FileError, type FileInfo, type FileSystem, type FileWatcher, hostDisk, type HostDisk, type HostDiskOptions, type Looked, machineEnv, type NodeWatchOptions, type Place, sameFile, type Turn, type WatchTarget } from "./hosts/disk";
export { HarnessClosed } from "./harness/closed";
export { readList } from "./loop/check";
