// A call a connection cannot sign (Q8 of 4.83's design): the connection is gone, the user's secrets
// document can't be read, its key or its headers' values wait on the host's switches at the place it
// now goes to, it has no key, or its sign-in is not there, could not be renewed or could not be kept. The connection's provider asks its key of the book at each call
// through pi-ai's own auth (`ApiKeyAuth.resolve`, provider.ts); where it has none to give, `resolve`
// answers with no key and with what it found, a code with its data and the layer's words for it, in
// the request's `env` (pi-ai's channel from a provider's auth to its own streams, `AuthResult.env`):
// that request's options carry it to the connection's stream and no other request's do. The stream
// takes it out before pi-ai's request code sees `env`, and ends the call itself, before any request
// is made, with the answer's `diagnostics` (pi-ai's place for a code and its data on an answer)
// naming it. No word of pi-ai's is made, and none is read: a sign-in's failure is known by the
// structured code of the `ModelsError` pi-ai rejects with, never by its words.
import type { AssistantMessage, JsonObject } from "@earendil-works/pi-ai";

/** Why a call could not be signed. A redirect refused is no failure of signing, and is known by the call's own fetch (call.ts), but is said with the same diagnostic. */
export type UnmadeCode = "connection_gone" | "connection_waits" | "secrets_unread" | "no_key" | "no_signin" | "signin_unrenewed" | "signin_store" | "redirected";

export interface Unmade {
  code: UnmadeCode;
  data: JsonObject;
  /** The layer's words for it, as it has always said it. */
  words: string;
}

const CODES: Readonly<Record<UnmadeCode, true>> = { connection_gone: true, connection_waits: true, secrets_unread: true, no_key: true, no_signin: true, signin_unrenewed: true, signin_store: true, redirected: true };

/** The key of `env` the finding rides under: the layer's own, which no provider reads. */
const UNMADE = "RPH_CALL_UNMADE";

/** What `resolve` answers for a call it cannot sign: no key, and the finding. */
export function unmadeAuth(unmade: Unmade): { auth: Record<string, never>; env: Record<string, string> } {
  return { auth: {}, env: { [UNMADE]: JSON.stringify(unmade) } };
}

function isUnmade(value: unknown): value is Unmade {
  if (typeof value !== "object" || value === null || !("code" in value) || !("words" in value) || !("data" in value)) return false;
  return typeof value.code === "string" && Object.hasOwn(CODES, value.code) && typeof value.words === "string" && typeof value.data === "object" && value.data !== null;
}

/** A request's `env` read for the finding, and the `env` the request goes on with, the finding taken out (none where nothing is left). */
export function unmadeIn(env: Readonly<Record<string, string>> | undefined): { unmade?: Unmade; env?: Record<string, string> } {
  if (env === undefined || !Object.hasOwn(env, UNMADE)) return env === undefined ? {} : { env: { ...env } };
  const { [UNMADE]: found, ...rest } = env;
  let unmade: unknown;
  try {
    unmade = JSON.parse(found ?? "");
  } catch {
    unmade = undefined;
  }
  return { ...(isUnmade(unmade) ? { unmade } : {}), ...(Object.keys(rest).length > 0 ? { env: rest } : {}) };
}

/** The code an answer ended on where its call could not be signed or was refused a redirect: from its diagnostics. */
export function unmadeCodeOf(answer: AssistantMessage): UnmadeCode | undefined {
  for (const diagnostic of answer.diagnostics ?? []) if (Object.hasOwn(CODES, diagnostic.type)) return diagnostic.type as UnmadeCode;
  return undefined;
}

/** A call ended for what its finding says: thrown where the call would be made, and its answer made from it. */
export class UnmadeCall extends Error {
  constructor(readonly unmade: Unmade) {
    super(unmade.words);
  }
}
