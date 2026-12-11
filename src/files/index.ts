// Guidance from files (§5): agent definitions, instruction stacks, skills, rules and prompt parts,
// loaded in layers through the host's `FilesPort`, and the engine for the user's triggered rules.
// The types and how they are used are in `api.ts`.

export * from "./api";
export { type Checked, checkRule, type Looked } from "./check";
export { createFacts, listFacts, OWN_FACTS } from "./facts";
export { givenFor, mayStart, maySpeak, type PermissionCheck, permittedNames, purposeFields, type PurposeList, speakPermission, startPermission } from "./definitions";
export { canUseTool, filterPermittedTools, isKnownRight, type RightRegistry, type RightTool, rightState, unsectionedFor, windowRight } from "./rights";
export { loadGuidance } from "./guidance";
export { PartFields, partsApi } from "./preview";
export { changes, changesText, holdsNothing, snapshot } from "./stack";
export { type PatternRun, runPattern } from "./pattern";
export { parseTemplate } from "./template";
