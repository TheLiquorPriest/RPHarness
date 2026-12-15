// Each of a user's connections as one of pi-ai's providers, in his `Models` (index.ts keeps them as
// his connections change: one is set when a connection is saved, replaced when it changes, deleted
// when it goes). Its id is `connection:<connection id>` (`providerIdOf`). A call on a connection goes
// through `Models.streamSimple` to its provider: pi-ai asks the provider's auth for the key and
// headers, and the provider's stream makes the call (call.ts `makeCall`) on pi-ai's own provider of
// the connection's kind (`CallDeps.request`), with the model's provider set back to the kind's id, so
// that the request pi-ai builds is the one it has always built.
//
// On Pi: a provider is written here as the object pi-ai's `Provider` is, as Pi's own app writes one
// (apps/p4/plugins/providers/held-provider.ts), not made with `createProvider`: its models are known
// only as the connection names them (its own model, the ones it gives limits for, the ones its server
// listed, a named kind's whole catalogue), read when asked, and a compatible server's list is
// fetched through `refreshModels` as pi-ai refreshes a dynamic provider. Its auth is pi-ai's
// `ApiKeyAuth`, resolved at each call from the user's documents (book.ts); a call it cannot sign
// carries what it found to its stream (unmade.ts). Its models of every type (`getAllModels`) are its
// chat models (none for a provider of classifiers alone, which writes nothing) and its kind's image and
// classifier models as pi's catalogue lists them; it draws (`generateImages`) and classifies
// (`classify`) on pi-ai's own provider of its kind, as it streams (draw.ts, classify.ts).
import type { Api, AssistantMessage, AssistantMessageEventStream, AuthContext, AuthResult, DeferredCancelOptions, DeferredFetchOptions, DeferredHandle, Model, MutableModels, Provider, RefreshModelsContext, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import { ModelsError, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ModelLimitsEntry } from "../contract";
import type { BareConnection, Connection, Signing } from "./book";
import type { CallDeps, ConnectionCall, Given } from "./call";
import { providerIdOf } from "./book";
import { CONNECTION_CALL, NO_KEY, askOf, callFetch, endWith, failedWith, makeCall, modelOn, shapeOf, termsOf, thrownAnswer } from "./call";
import type { ProviderKind } from "./kinds";
import { classifiesOn } from "./classify";
import { drawsOn } from "./draw";
import { NO_FETCH, keyWayOf } from "./kinds";
import { unmadeAuth, unmadeIn, UnmadeCall } from "./unmade";
import { errorWords, redact } from "./words";

/** A model a compatible server listed, with what it said of its limits. */
export interface Listed {
  id: string;
  name: string;
  reported: ModelLimitsEntry;
}

/** A connection's provider, with the list its server gave at its last refresh. */
export interface ConnectionProvider extends Provider {
  /** The models its server listed at its last refresh; none before the first. */
  listed(): readonly Listed[];
  /** Lists a model an agent runs on that it does not list yet (an id the agent's definition names), so that a conversation configured to it finds it (`getModel`). */
  lists(model: string): void;
}

/** How a connection's server is asked for its models: its own list, with the key and headers its auth resolved. */
export type ListModels = (connection: Connection, auth: AuthResult, signal: AbortSignal) => Promise<Listed[]>;

/** pi-ai reads credentials from nowhere but the book: no environment variable, no file of another program's, ever signs a call. */
export const NOWHERE: AuthContext = { env: async () => undefined, fileExists: async () => false };

/** What a connection's auth answers for a call: its key (none where it signs with none, a sign-in's token where it signs in) and its headers' values, or what it found that keeps the call from being signed. */
async function authOf(deps: Pick<CallDeps, "pi" | "book" | "warn" | "dropped">, set: Connection, kind: ProviderKind, signal: AbortSignal | undefined): Promise<AuthResult> {
  // The connection as the book holds it at the call: its place and its values may have changed since its provider was set (`set`).
  const connection = await deps.book.connection(set.id);
  if (connection === null) return unmadeAuth({ code: "connection_gone", data: { connection: set.name }, words: "This call's connection is no longer there: pick another on the Connections page." });
  let signin: AuthResult | undefined;
  if (connection.auth === "signin") {
    try {
      signin = await deps.pi.getAuth(kind.id, signal !== undefined ? { signal } : {});
    } catch (error) {
      if (!(error instanceof ModelsError)) throw error;
      // pi-ai's code says which: a sign-in it could not renew, or one its store could not keep or read, said in the store's own words (the book's, which name the sign-ins).
      if (error.code === "oauth") return unmadeAuth({ code: "signin_unrenewed", data: { connection: connection.name, provider: kind.id }, words: `The ${kind.name} sign-in couldn't be renewed: sign in again on the Connections page.` });
      return unmadeAuth({ code: "signin_store", data: { connection: connection.name, provider: kind.id }, words: errorWords(error.cause ?? error) });
    }
    if (signin === undefined) return unmadeAuth({ code: "no_signin", data: { connection: connection.name, provider: kind.id }, words: `There is no sign-in to ${kind.name}, which the connection "${connection.name}" uses: sign in on the Connections page.` });
  }
  let signing: Signing;
  try {
    signing = await deps.book.signing(connection);
  } catch (error) {
    // The user's secrets document couldn't be read: said in the book's own words.
    return unmadeAuth({ code: "secrets_unread", data: { connection: connection.name }, words: errorWords(error) });
  }
  if ("waits" in signing) return unmadeAuth({ code: "connection_waits", data: { connection: connection.name }, words: signing.waits });
  if (signin !== undefined) return { ...signin, auth: { ...signin.auth, ...(signing.headers !== undefined ? { headers: { ...signin.auth.headers, ...signing.headers } } : {}) } };
  if (connection.auth === "none") return { auth: { apiKey: NO_KEY, ...(signing.headers !== undefined ? { headers: signing.headers } : {}) } };
  if (signing.key === undefined) return unmadeAuth({ code: "no_key", data: { connection: connection.name }, words: `The connection "${connection.name}" has no key: add one on the Connections page.` });
  // The key, and what the connection gives beside it, go into a request as its provider's own auth says (Cloudflare's gateway sends the key in a header of its own, with its account in the address): its resolve is given them as the credential pi-ai would keep, and reads nothing of the machine's (`NOWHERE`).
  // Only the settings its key setup asks are handed on, each a part of the key's place (book.ts); one of another name, written into the document by hand, would steer where the key goes with no switch asked: it stays in the document, is never handed on, and is said once by its name.
  const asked = (await keyWayOf(kind))?.settings.map((s) => s.name) ?? [];
  const settings = Object.fromEntries(Object.entries(connection.settings ?? {}).filter(([name]) => asked.includes(name)));
  const unasked = Object.keys(connection.settings ?? {}).filter((name) => !asked.includes(name) && !deps.dropped.has(JSON.stringify([connection.id, "setting", name])));
  if (unasked.length > 0) {
    for (const name of unasked) deps.dropped.add(JSON.stringify([connection.id, "setting", name]));
    deps.warn("A setting of a connection is not one its provider asks; it is not sent.", { connection: connection.name, provider: kind.id, names: unasked });
  }
  const resolve = deps.pi.getProvider(kind.id)?.auth.apiKey?.resolve;
  const resolved = resolve === undefined ? undefined : await resolve({ ctx: NOWHERE, credential: { type: "api_key", key: signing.key, ...(Object.keys(settings).length > 0 ? { env: settings } : {}) }, signal: signal ?? new AbortController().signal });
  if (resolved === undefined) return unmadeAuth({ code: "no_key", data: { connection: connection.name }, words: `The connection "${connection.name}" has no key: add one on the Connections page.` });
  const headers = resolved.auth.headers !== undefined || signing.headers !== undefined ? { headers: { ...resolved.auth.headers, ...signing.headers } } : {};
  return { auth: { ...resolved.auth, ...headers }, ...(resolved.env !== undefined ? { env: resolved.env } : {}) };
}

/** What pi-ai's `Models` handed a connection's stream beside the call: the resolved key and headers, the `env` without the finding, and the finding (unmade.ts). */
function givenOf(options: SimpleStreamOptions | undefined): Given {
  const { unmade, env } = unmadeIn(options?.env);
  return {
    ...(options?.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
    ...(options?.headers !== undefined ? { headers: options.headers } : {}),
    ...(env !== undefined ? { env } : {}),
    ...(options?.identity !== undefined ? { identity: options.identity } : {}),
    ...(unmade !== undefined ? { unmade } : {}),
  };
}

/** The connection's call a request carries, or one made from the request alone (a caller that is not the layer's: its model, its effort and its options, at the levels every chat shares). */
async function callOf(deps: CallDeps, connection: Connection, model: Model<Api>, options: SimpleStreamOptions | undefined): Promise<ConnectionCall> {
  // pi-ai hands a request's options on whole: the layer's call rides among them under its own key.
  const carried = (options as Record<string, unknown> | undefined)?.[CONNECTION_CALL] as ConnectionCall | undefined;
  if (carried !== undefined) {
    carried.reached = true;
    return carried;
  }
  const choice = { user: deps.user, connectionId: connection.id, model: model.id, ...(options?.reasoning !== undefined ? { effort: options.reasoning } : {}) };
  const shape = await shapeOf(deps, choice);
  const terms = await termsOf(deps, { user: deps.user });
  return { shape, ask: askOf(options ?? {}, choice, shape, terms.settings, () => deps.settings({ user: deps.user })), terms };
}

/** Whether pi-ai's underlying provider for `kind` supports deferred async responses (`4.111 (a)`). */
export function supportsDeferred(pi: Pick<MutableModels, "getProvider">, kind: ProviderKind): boolean {
  return !kind.apis.some((api) => Object.hasOwn(NO_FETCH, api)) && pi.getProvider(kind.id)?.fetchDeferred !== undefined;
}

/** A connection of a kind pi-ai offers, as one of pi-ai's providers (see the head of this file). */
export function connectionProvider(deps: CallDeps, connection: BareConnection, kind: ProviderKind, list: ListModels, named: Set<string>): ConnectionProvider {
  const id = providerIdOf(connection.id);
  /**
   * The addresses this connection's own auth gave (a sign-in's, `AuthResult.auth.baseUrl`), which
   * pi-ai sets on the model it hands the stream and nowhere else: a model's address is taken only
   * where it is one of them, so that whoever holds the user's models can't send the connection's key
   * anywhere else.
   */
  const given = new Set<string>();
  const resolve = async (signal: AbortSignal | undefined): Promise<AuthResult> => {
    const result = await authOf(deps, connection, kind, signal);
    if (result.auth.baseUrl !== undefined) given.add(result.auth.baseUrl);
    return result;
  };
  let listed: readonly Listed[] = [];
  let models: Model<Api>[] | undefined;
  const modelsOf = (): Model<Api>[] => {
    if (models !== undefined) return models;
    // A provider of classifiers alone writes nothing: it lists no chat model, not even one its connection names.
    if (!kind.writes) return (models = []);
    const ids = new Set<string>();
    if (kind.compatible === undefined) for (const m of deps.pi.getModels(kind.id)) ids.add(m.id);
    if (connection.model !== undefined && connection.model !== "") ids.add(connection.model);
    for (const one of [...Object.keys(connection.limits ?? {}), ...Object.keys(connection.reported ?? {}), ...listed.map((m) => m.id), ...named]) ids.add(one);
    models = [...ids].map((one) => ({ ...modelOn(deps.pi, kind, connection, one).model, provider: id }));
    return models;
  };
  const streamSimple = (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream => {
    const out = createAssistantMessageEventStream();
    void (async () => {
      const signed = givenOf(options);
      try {
        const call = await callOf(deps, connection, model, options);
        // An address its own auth gave (a sign-in's) stands over the connection's, as pi-ai sends it; any other a model names is left aside, and the call goes to the connection's own.
        const shape = model.baseUrl !== call.shape.model.baseUrl && given.has(model.baseUrl) ? { ...call.shape, model: { ...call.shape.model, baseUrl: model.baseUrl } } : call.shape;
        await makeCall(deps, shape, context, call.ask, call.terms, options?.signal, out, signed);
      } catch (error) {
        endWith(out, thrownAnswer(model, error, options?.signal?.aborted === true, deps.now()));
      }
    })();
    return out;
  };
  const deferredModel = async (model: Model<Api>): Promise<Model<Api>> => {
    const current = (await deps.book.connection(connection.id)) ?? connection;
    const resolved = modelOn(deps.pi, kind, current, model.id).model;
    return model.baseUrl !== resolved.baseUrl && given.has(model.baseUrl) ? { ...resolved, baseUrl: model.baseUrl } : resolved;
  };
  const pollProvider = (): Provider | undefined => deps.pi.getProvider(kind.id);
  const pollOptions = (options: DeferredFetchOptions | DeferredCancelOptions | undefined, signed: Given): DeferredCancelOptions => ({
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    ...(options?.telemetry !== undefined ? { telemetry: options.telemetry } : {}),
    ...(options?.onPayload !== undefined ? { onPayload: options.onPayload } : {}),
    ...(options?.onResponse !== undefined ? { onResponse: options.onResponse } : {}),
    ...(signed.apiKey !== undefined ? { apiKey: signed.apiKey } : {}),
    ...(signed.headers !== undefined ? { headers: signed.headers } : {}),
    ...(signed.env !== undefined ? { env: signed.env } : {}),
    ...(signed.identity !== undefined ? { identity: signed.identity } : {}),
    fetch: callFetch(deps.fetch, {}, () => undefined),
  });
  const fetchDeferred = (model: Model<Api>, handle: DeferredHandle, options?: DeferredFetchOptions): AssistantMessageEventStream => {
    const out = createAssistantMessageEventStream();
    void (async () => {
      const signed = givenOf(options);
      try {
        if (signed.unmade !== undefined) throw new UnmadeCall(signed.unmade);
        const underlying = pollProvider();
        if (underlying?.fetchDeferred === undefined) throw new Error(`The connection "${connection.name}" does not support deferred responses.`);
        const target = await deferredModel(model);
        const terms = await termsOf(deps, { user: deps.user });
        deps.unsteer();
        const forwarded: DeferredFetchOptions = {
          ...(options?.wait !== undefined ? { wait: options.wait } : {}),
          ...pollOptions(options, signed),
        };
        const stream = underlying.fetchDeferred(target, handle, forwarded);
        const redactError = async (answer: AssistantMessage): Promise<AssistantMessage> => {
          if (answer.stopReason !== "error") return answer;
          const secrets = await deps.book.secretValues().catch(() => [] as string[]);
          return { ...answer, errorMessage: redact(failedWith(answer), secrets, terms.settings) };
        };
        for await (const event of stream) {
          if (event.type === "error") {
            out.push({ ...event, error: await redactError(event.error) });
            out.end();
            return;
          }
          if (event.type === "done") {
            const ended = await redactError(event.message);
            if (ended.stopReason === "error") out.push({ type: "error", reason: "error", error: ended });
            else out.push({ ...event, message: ended });
            out.end();
            return;
          }
          out.push(event);
        }
        out.end(await redactError(await stream.result()));
      } catch (error) {
        endWith(out, thrownAnswer(model, error, options?.signal?.aborted === true, deps.now()));
      }
    })();
    return out;
  };
  const cancelDeferred = async (model: Model<Api>, handle: DeferredHandle, options?: DeferredCancelOptions): Promise<void> => {
    const signed = givenOf(options);
    if (signed.unmade !== undefined) throw new UnmadeCall(signed.unmade);
    const underlying = pollProvider();
    if (underlying?.cancelDeferred === undefined) return;
    const target = await deferredModel(model);
    deps.unsteer();
    await underlying.cancelDeferred(target, handle, pollOptions(options, signed));
  };
  return {
    id,
    name: connection.name,
    auth: { apiKey: { name: connection.name, resolve: ({ signal }) => resolve(signal) } },
    getModels: modelsOf,
    // Its kind's image and classifier models as pi's catalogue lists them, on this connection: at its address where it gives one and its kind takes one (`draw.ts`, `classify.ts`).
    getAllModels: () => [...modelsOf(), ...(["image", "classifier"] as const).flatMap((type) => deps.pi.getModelsOfType(type, kind.id).map((m) => ({ ...m, provider: id, baseUrl: kind.takesAddress ? (connection.baseUrl ?? m.baseUrl) : m.baseUrl })))],
    generateImages: drawsOn(deps, connection, kind, given),
    classify: classifiesOn(deps, connection, kind, given),
    ...(supportsDeferred(deps.pi, kind) ? { fetchDeferred, cancelDeferred } : {}),
    ...(kind.compatible !== undefined
      ? {
          refreshModelsAuth: "configured" as const,
          async refreshModels(context: RefreshModelsContext): Promise<void> {
            if (!context.allowNetwork) return;
            const auth = await deps.pi.getAuth(id, { signal: context.signal });
            if (auth === undefined) return;
            const found = await list(connection, auth, context.signal);
            await context.publish({
              update: () => {
                listed = found;
                models = undefined;
              },
            });
          },
        }
      : {}),
    // The harness asks only for simple streams; a full one is made the same way, from the options every API shares.
    stream: (model, context, options) => streamSimple(model, context, options as SimpleStreamOptions | undefined),
    streamSimple,
    listed: () => listed,
    lists: (model) => {
      if (named.has(model)) return;
      named.add(model);
      models = undefined;
    },
  };
}
