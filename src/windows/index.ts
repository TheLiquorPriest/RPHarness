// Shared windows (release 1.2.2's design, section 6): named rooms several agents hold in their own
// windows, their files, the run's windows and the turn's reply as the window `reply`, and a window read
// whole by a host.
export type { EarlierTurnFolder, MemberRole, OpenWindowsDeps, ReplyWindow, SaidLine, SharedWindows, WindowAnswer, WindowChange, WindowLife, WindowMember, WindowReaderDeps, WindowRefusal } from "./api";
export { carryTurnWindows, isCarryableTurnWindow, isWindowName, laidOut, memberOf, REPLY, snapshotTurnWindows, whoOf, windowFields } from "./kept";
export { type KeptLayout, openWindows, ProcessWindows } from "./open";
export { windowReader } from "./reader";
