// What may run a command or call out (§16): a hook, a rule's command, a command tool, an MCP
// server, the address an HTTP tool calls, a connection's key at the place its connection now
// goes to, and code mode, which runs a model's own scripts (4.96).
// None of them acts until it is switched on from the host's own command line; one written
// in a file, or added in the UI, waits. The host keeps that registry, and only its own command line
// changes it. RPH only reads it, and lists what waits.

import type { Scope } from "./common";
import type { LayerLevel } from "./files";

/**
 * The kinds of thing that run a command or call out. A `connection` is one whose key or headers'
 * values were given for another place than it now goes to, or kept with no place (READINGS R-53):
 * its `name` is the connection's, its `target` its place as the model layer writes it (`placeOf`).
 * An `mcp-sign-in` is an origin the sign-in to an MCP server reached at an address calls besides the
 * server's own: its `name` is the server's, its `target` the origin (`URL.origin`).
 * `code-mode` is code mode (4.96), one for each user: its `name` is `codemode`, the tool's, and its
 * `target` `pi-codemode`, the engine's name, which an update of the product leaves as it is, so that
 * what the owner allowed stays on.
 */
export type SwitchableKind = "hook" | "rule-command" | "command-tool" | "mcp-server" | "http-tool" | "mcp-sign-in" | "connection" | "code-mode";

/** A thing that runs a command or calls out, as its file or the UI names it. */
export interface Switchable {
  kind: SwitchableKind;
  name: string;
  /**
   * What it runs or calls, exactly as written: the command line, or the address. It is part of
   * what was switched on: once it changes, the thing waits again, so a file edited after the
   * switch cannot point a switched-on name at another command or address (§16).
   */
  target: string;
}

/** Where a thing stands: switched on; waiting to be (written in a file or added in the UI, or never seen by the registry); or switched off. */
export type SwitchState = "on" | "waiting" | "off";

/**
 * The host's registry of what is switched on, each user's own (C31, R-9, §16): the commands and
 * addresses written in his files run as him, so a thing switched on for one user is not on for
 * another of the same kind, name and target. Without it, everything that runs a command or calls
 * out is off.
 */
export interface SwitchesPort {
  /** Where a thing stands for the user. A thing the registry has never seen for him waits. */
  state(user: string, thing: Switchable): Promise<SwitchState>;
}

/**
 * One thing a scope's files name that runs a command or calls out (C3, §16): a hook, a rule's
 * command, a command tool, an HTTP tool's address, an MCP server, or an origin the sign-in to one
 * calls, as the pages and the server's own command line list what waits for a switch (R-46).
 */
export interface ExternalEntry {
  kind: Exclude<SwitchableKind, "connection">;
  /** Its name as the switches know it: the rule's, the tool's, the hook's or the server's. */
  name: string;
  /** Exactly what it runs or calls, as written: the command line, or the address; for an `mcp-sign-in`, the origin; empty where its file gives neither. */
  runs: string;
  /** The file it is written in, as a path in the agents' view, and that file's level. */
  path: string;
  level: LayerLevel;
  /** Where it stands, as the host's switches say now: a thing just written, or changed, waits. */
  state: SwitchState;
  /** What keeps it from working as written, in words: a file that does not read, a field it lacks. */
  problem?: string;
  /** For an `mcp-server` reached at an address that asks for a sign-in: where its sign-in stands. */
  signIn?: ServerSignInState;
}

/** Where signing in to one of his servers stands (an MCP server reached at an address that asks for it). */
export interface ServerSignInState {
  /** It asked for a sign-in and holds no tokens that work. */
  needed: boolean;
  signedIn: boolean;
  /** Until when its access holds (the harness renews it when a call needs it); null when not signed in. */
  until: number | null;
  /** The flow open for it, if one is. */
  flow: string | null;
  /** Why its last flow ended without signing in, for a while after; null otherwise. */
  ended: string | null;
  /** Every origin its sign-in has been found to call besides the server's own, with where its switch stands. */
  calls: { origin: string; state: SwitchState }[];
}

/** What starting a sign-in came to. */
export type ServerSignInStart =
  /** Signed in at once: the tokens kept were renewed. */
  | { signedIn: true }
  /** It waits for these origins to be switched on (kind `mcp-sign-in`); nothing was sent to them. Start it again once they are on. */
  | { waits: string[] }
  /** The address he opens, and the address the answer comes back to. */
  | { flow: string; url: string; redirect: string };

/**
 * What the page a browser comes back to on the harness's listener is written from: a code arrived (the
 * browser's part is done; the harness has yet to finish the sign-in), or none did, with what the
 * authorization server said of why where it said anything, cleaned of secrets.
 */
export type SignInPage = { arrived: true } | { arrived: false; details?: string };

export interface ServerSignInApi {
  /**
   * Starts, or goes on with, signing in to a server of his that asks for it, once its own switch is on (refused,
   * named, while it is not). `redirect`: the host's own https route that hands the answer to `finish`. `listen`:
   * the harness listens on this machine for the answer; only where the host asks. Without either, the answer is
   * the address his browser ended at, pasted to `finish`. `listen` takes `page`, the host's HTML for the page
   * the browser comes back to: one listen without it is refused before anything listens or is sent.
   */
  start(server: string, options?: { redirect?: string } | { listen: true; page: (page: SignInPage) => string }): Promise<ServerSignInStart>;
  /** Finishes a flow with the address his browser ended at, pasted, or with what the host's route received. */
  finish(flow: string, answer: { url: string } | { code: string; state: string; iss?: string }): Promise<ServerSignInState>;
  cancel(flow: string): Promise<void>;
  /** Forgets the server's tokens and its registered client. */
  out(server: string): Promise<void>;
  state(server: string): Promise<ServerSignInState>;
}

/** `Harness.external` (C3): everything a scope's files name that runs a command or calls out. */
export interface ExternalApi {
  /** Each such thing, its state asked of the host's switches as it is listed, so a new one is listed waiting. */
  list(scope: Scope): Promise<ExternalEntry[]>;
  /** His servers' sign-ins: the owner's own presses. */
  signIn(user: string): ServerSignInApi;
}
