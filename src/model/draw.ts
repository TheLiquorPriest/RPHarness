// A picture drawn on the user's connection for pictures (4.106): the settings `pictures.connection` and
// `pictures.model` name where, at the levels every chat shares; nothing draws while either is none.
//
// On Pi: the call is pi-ai's own. The caller goes through the user's `Models.generateImages` with the
// model on the connection's provider (provider.ts), so pi-ai resolves the connection's key and headers
// through its auth as it does for a chat call; the connection's provider hands the request to pi-ai's
// own provider of the connection's kind (OpenRouter's two image APIs today), whose module builds and
// sends it. Which providers draw, their image models and their APIs are read from pi-ai's catalogue
// (`getModelsOfType("image", kind)`), never from a list of the harness's: a provider pi-ai comes to
// draw on draws here with no change. A model newer than the catalogue is drawn with where
// `pictures.api` names one of the APIs its provider's image models speak; its price is then the
// provider's bill where it gives one, else none.
//
// The tries are pi-ai's: its engine for a whole call (`retryAssistantCall`, by this repository's patch
// of pi-ai) makes each try a whole `generateImages`, and the decision and the wait it asks for are the
// user's `calls.*` and the connection's own, the wait on the layer's clock. A failed try is judged by
// `failureOf` on what the layer's fetch saw (the status, a server not reached, a redirect refused, the
// provider's own body), never by pi-ai's words, and each is told once. pi-ai's tries inside a request
// (`maxRetries`) are set to none, as for a conversation's call: a 200 whose body says a failure is
// judged after the request and is made again only as a whole call.
//
// What stays the layer's own, each with its case:
// - The wait for each try (`pictures.waitSeconds`): the layer's own timer on the call's signal, so a
//   try that never answered is known as a timeout by structure. pi-ai's `timeoutMs` would end it in
//   words of pi-ai's, by which alone it could be told from any other failure.
// - The words: pi-ai answers every failure as a sentence of its own (`errorMessage`). None of it is
//   read or passed on; a failure is a code with its data (`DrawFailure`), the provider's own words
//   quoted where its failed response gave any, and the model's own text where it drew nothing.
//
// Each try holds the connection's throttle, as every call does, and goes out through the layer's
// fetch, which follows no redirect, so the connection's key goes nowhere but where it was given for.

import type { AssistantImages, ImageApi, ImageContent, ImageModel, ImagesContext, ImagesOptions, Usage as PiUsage } from "@earendil-works/pi-ai";
import { retryAssistantCall } from "@earendil-works/pi-ai/utils/retry";
import { addUsage as addPiUsage } from "@earendil-works/pi-durable";
import type { CallFailureKind, DrawAsk, DrawFailure, Drawn, DrawnPicture, Scope, UnmadeCode, Usage, UserScope } from "../contract";
import type { ModelSettings } from "../harness/settings";
import { addUsage, emptyUsage, usageOf } from "../loop/budget";
import type { Connection } from "./book";
import { providerIdOf } from "./book";
import { type CallDeps, sleepOn, throttleOf } from "./call";
import { cooldownKeyOf } from "./cooldown";
import { askedWait, type CallFailure, failureOf, retried, retriesOf, retryTermsOf, retryWait } from "./failure";
import { kindOf, type ProviderKind } from "./kinds";
import { charsTokens } from "./tokens";
import { unmadeIn } from "./unmade";
import { failureWords, REDIRECT_REFUSED, redact } from "./words";

/** The key a picture call's record rides pi-ai's options under, as a chat call's does (`CONNECTION_CALL`). */
export const PICTURE_CALL = "rphPictureCall";

/** What a picture call tells its caller as it goes: a wait for the connection's throttle (and, with `ms`, its end), and each failed try. */
export type DrawEvent =
  | { kind: "wait"; connection: string; for: "minute" | "place"; ms?: number }
  | { kind: "try_failed"; connection: string; model: string; failure: CallFailureKind | UnmadeCode; status?: number; said?: string; tries: number; retries: number; retried: boolean; wait?: number; asked?: number; usage?: Usage };

/** A picture call's record, riding the request's options to the connection's provider: what it is made under, who hears of it, and what it came to. */
export interface PictureCall {
  settings: ModelSettings;
  told(event: DrawEvent): void;
  /** What its tries spent, summed, as the contract counts it. */
  spent: Usage;
  /** The same in pi-ai's own report, where any try reported any. */
  piSpent?: PiUsage;
  /** Why it ended with no picture, where it did. */
  failure?: DrawFailure;
  /** Its tries made (each a call on the connection). */
  tries: number;
}

/** What the connection's provider gives pi-ai for a picture: `generateImages`, where its kind's provider in pi-ai draws. */
export type DrawsOn = (model: ImageModel<ImageApi>, context: ImagesContext, options?: ImagesOptions) => Promise<AssistantImages>;

/** The image APIs the image models of a kind's provider in pi-ai speak, read from its catalogue. */
export function pictureApis(deps: Pick<CallDeps, "pi">, kind: ProviderKind): string[] {
  return [...new Set(deps.pi.getModelsOfType("image", kind.id).map((m) => m.api))];
}

/** Whether a kind draws in pi-ai: its provider can generate pictures, and its catalogue lists image models. */
export function kindDraws(deps: Pick<CallDeps, "pi">, kind: ProviderKind): boolean {
  return deps.pi.getProvider(kind.id)?.generateImages !== undefined && deps.pi.getModelsOfType("image", kind.id).length > 0;
}


/** What a try's fetch saw: the status, a server not reached, a redirect refused, the wait a failed response asked for, and that response's own body. A classifier's tries see the same (classify.ts). */
export interface Seen {
  status?: number;
  unreached?: boolean;
  redirected?: boolean;
  asked?: number;
  body?: string;
}

/** The fetch a try goes out through: no redirect followed, and what it saw noted on `seen`; a failed response's body read and handed on whole. */
export function seeingFetch(fetch: typeof globalThis.fetch, seen: Seen, now: () => number): typeof globalThis.fetch {
  const seeing = async (input: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]): Promise<Response> => {
    let response: Response;
    try {
      response = await fetch(input, { ...init, redirect: "error" });
    } catch (error) {
      const said = error instanceof Error ? `${error.name} ${error.message} ${"code" in error ? String(error.code) : ""}` : String(error);
      seen.redirected = REDIRECT_REFUSED.test(said);
      seen.unreached = init?.signal?.aborted !== true && !seen.redirected;
      throw error;
    }
    seen.status = response.status;
    if (response.ok) return response;
    const asked = askedWait(response.headers, now());
    if (asked !== undefined) seen.asked = asked;
    seen.body = await response.text();
    return new Response(seen.body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
  return Object.assign(seeing, { preconnect: fetch.preconnect });
}

/** Whether a model has a price, so that a call on it with no bill of its provider's is reckoned and not unpriced. */
function priced(model: ImageModel<ImageApi>): boolean {
  const { input, output, cacheRead, cacheWrite, imageOutput } = model.cost;
  return input + output + cacheRead + cacheWrite + (imageOutput ?? 0) > 0;
}

/** An answer of no picture, in pi-ai's shape and with no words: the record holds why. */
function noImages(model: ImageModel<ImageApi>, stopReason: "error" | "aborted", at: number): AssistantImages {
  return { api: model.api, provider: model.provider, model: model.id, output: [], stopReason, timestamp: at };
}

/** A record for a picture call that came with none (a caller that is not the layer's): made at the levels every chat shares, telling nobody. */
async function recordOf(deps: CallDeps, options: ImagesOptions | undefined): Promise<PictureCall> {
  const carried = (options as Record<string, unknown> | undefined)?.[PICTURE_CALL] as PictureCall | undefined;
  return carried ?? { settings: await deps.settings({ user: deps.user }), told: () => {}, spent: emptyUsage(), tries: 0 };
}

/**
 * The connection's `generateImages` (provider.ts), for a kind whose provider in pi-ai draws: the
 * connection's throttle held, each try made on pi-ai's own provider of the kind at the connection's
 * address with the key pi-ai's `Models` resolved, and made again as a failed call is. It never
 * rejects, as pi-ai's never does: what it came to is on the call's record.
 */
export function drawsOn(deps: CallDeps, connection: Connection, kind: ProviderKind, given: ReadonlySet<string>): DrawsOn {
  return async (model, context, options) => {
    const record = await recordOf(deps, options);
    const answer = await tried(model, context, options, record);
    // What pi-ai's span of the call (`pi.ai.request`) carries is what all its tries spent, summed: the call is the one request it observes.
    return record.piSpent !== undefined ? { ...answer, usage: record.piSpent } : answer;
  };

  /** The call's tries, to the answer its last ended with. */
  async function tried(model: ImageModel<ImageApi>, context: ImagesContext, options: ImagesOptions | undefined, record: PictureCall): Promise<AssistantImages> {
    const { settings } = record;
    const fail = (failure: DrawFailure, stopReason: "error" | "aborted" = "error"): AssistantImages => {
      record.failure = failure;
      return noImages(model, stopReason, deps.now());
    };
    const signal = options?.signal;
    const { unmade, env } = unmadeIn(options?.env);
    if (unmade !== undefined) return fail({ code: unmade.code, connection: connection.name });
    const cooldownKey = cooldownKeyOf(deps.user, connection.id, { ...(options?.apiKey !== undefined ? { apiKey: options.apiKey } : {}), ...(options?.headers !== undefined ? { headers: options.headers } : {}) });
    const cooled = deps.cooldowns?.active(cooldownKey, deps.now());
    if (cooled !== undefined) {
      const remaining = Math.max(1, cooled.until - deps.now());
      record.told({ kind: "try_failed", connection: connection.name, model: model.id, failure: "credit", status: 429, ...(cooled.words !== "" ? { said: cooled.words } : {}), tries: 0, retries: 0, retried: false, asked: remaining });
      return fail({ code: "failed", connection: connection.name, model: model.id, kind: "credit", status: 429, ...(cooled.words !== "" ? { said: cooled.words } : {}), tries: 0 });
    }
    const own = deps.pi.getProvider(kind.id);
    const generateImages = own?.generateImages;
    if (own === undefined || generateImages === undefined) return fail({ code: "draws_none", connection: connection.name, provider: kind.id });
    // An address its own auth gave stands over the connection's, as for a chat call; any other a model names is left aside. A kind that takes no address of a connection's goes to its provider's.
    const providerAddress = deps.pi.getModelOfType("image", kind.id, model.id)?.baseUrl ?? own.baseUrl ?? "";
    const baseUrl = given.has(model.baseUrl) ? model.baseUrl : kind.takesAddress ? (connection.baseUrl ?? providerAddress) : providerAddress;
    const sent: ImageModel<ImageApi> = { ...model, provider: kind.id, baseUrl };
    const { [PICTURE_CALL]: _record, ...rest } = (options ?? {}) as ImagesOptions & Record<string, unknown>;
    const isPriced = priced(model);
    // A place among its calls at once and room in its minute, its prompt's tokens by the one count at its connection's ratio; pictures given count as nothing, as the estimate of a picture to be drawn from cannot know them.
    const estimate = charsTokens(context.input.reduce((n, part) => n + (part.type === "text" ? part.text.length : 0), 0), deps.ratioOf(connection.name) ?? settings.charsPerToken);
    const forever = new AbortController().signal;
    const taken = await deps.throttles.take(connection.id, throttleOf(settings, connection), estimate, signal ?? forever, (wait) => {
      const from = deps.now();
      record.told({ kind: "wait", connection: connection.name, for: wait });
      return () => record.told({ kind: "wait", connection: connection.name, for: wait, ms: deps.now() - from });
    });
    if (taken === undefined) return fail({ code: "stopped" }, "aborted");
    if ("tooBig" in taken) return fail({ code: "too_big", connection: connection.name, max: taken.tooBig.max, value: taken.tooBig.value });
    const terms = retryTermsOf(settings);
    const secrets = await deps.book.secretValues().catch(() => [] as string[]);
    // What the model wrote is cleaned as a provider's failed body is: no secret of the connection goes on in it.
    const clean = (text: string): string => redact(text, secrets, settings);
    let spentTokens: number | undefined;
    /** What ended the call, where a try did: a picture, a stop, a model that drew none. */
    let ended: AssistantImages | undefined;
    /** The last try, where it failed: what its fetch saw, judged (none for a redirect refused, never tried again), what it spent, and whether it was told. */
    let failed: { failure?: CallFailure; said?: string; used?: Usage; told: boolean } | undefined;
    /** One try, a whole call on pi-ai's provider of the kind: its spend counted, and its end judged by what the layer's fetch saw, never by pi-ai's words. */
    const one = async (): Promise<AssistantImages> => {
      ended = undefined;
      failed = undefined;
      const seen: Seen = {};
      const late = new AbortController();
      const timer = deps.setTimeout(() => late.abort(), settings.pictures.wait);
      let answer: AssistantImages;
      try {
        // pi-ai makes the SDK's client as the try begins: what would steer it is taken out of the environment first, as for a chat call (index.ts `request`). Its fetch, the layer's, cleans it again as the request leaves.
        deps.unsteer();
        answer = await generateImages.call(own, sent, context, {
          ...rest,
          ...(env !== undefined ? { env } : {}),
          signal: signal === undefined ? late.signal : AbortSignal.any([signal, late.signal]),
          fetch: seeingFetch(deps.fetch, seen, deps.now),
          maxRetries: 0,
        });
      } finally {
        deps.clearTimeout(timer);
      }
      record.tries += 1;
      const used = answer.usage === undefined ? undefined : { ...usageOf(answer.usage, isPriced), calls: 1 };
      // A try whose answer reported no spend (a refusal before any picture) counts its call and no tokens, and on a priced model nothing spent, as a chat call broken before its answer does.
      const spent = used ?? { ...emptyUsage(), calls: 1, ...(isPriced ? { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } : {}) };
      if (answer.usage !== undefined) {
        // In pi's own form, for Pi's ledger of the conversation, summed by Pi's own sum: a try on a model no price is known for, and no bill, is marked unpriced.
        const report = { ...answer.usage, cost: { ...answer.usage.cost, ...(!isPriced && answer.usage.cost.totalFromProvider !== true ? { unpriced: 1 } : {}) } };
        if (record.piSpent === undefined) record.piSpent = report;
        else addPiUsage(record.piSpent, report);
      }
      addUsage(record.spent, spent);
      if (answer.usage !== undefined) spentTokens = (spentTokens ?? 0) + answer.usage.totalTokens;
      // A picture that came back whole was drawn and paid for: it is given back, whatever stopped after. Nothing more is sent after a stop.
      // Its words are joined first and cleaned as one, so that a secret split across two of its parts does not pass.
      if (answer.stopReason === "stop" && answer.output.some((part) => part.type === "image")) {
        const said = clean(answer.output.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"));
        ended = { ...answer, output: [...answer.output.filter((part) => part.type !== "text"), ...(said !== "" ? [{ type: "text" as const, text: said }] : [])] };
        return ended;
      }
      if (signal?.aborted === true) {
        ended = fail({ code: "stopped" }, "aborted");
        return ended;
      }
      if (answer.stopReason === "stop") {
        const said = clean(answer.output.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")).trim();
        ended = fail({ code: "no_picture", connection: connection.name, model: model.id, tries: record.tries, ...(said !== "" ? { said } : {}) });
        // Said to pi-ai's engine as a call that did not fail, so that it is not made again.
        return { ...ended, stopReason: "stop" };
      }
      if (seen.redirected === true) failed = { ...(used !== undefined ? { used } : {}), told: false };
      else {
        const said = seen.body === undefined ? undefined : redact(failureWords(`${seen.status ?? ""}: ${seen.body}`), secrets, settings);
        const failure = failureOf(said ?? "", { ...(seen.status !== undefined ? { status: seen.status } : {}), ...(seen.unreached === true ? { unreached: true } : {}), ...(late.signal.aborted ? { silent: true } : {}), ...(seen.asked !== undefined ? { asked: seen.asked } : {}) }, terms);
        failed = { failure, ...(said !== undefined ? { said } : {}), ...(used !== undefined ? { used } : {}), told: false };
      }
      // A failed try, as pi-ai's engine knows one; pi-ai's words stay with it, unread.
      return { ...answer, stopReason: "error" };
    };
    /** Tells the last failed try: made again after `wait`, or not. */
    const tell = (last: NonNullable<typeof failed>, retries: number, wait?: number): void => {
      last.told = true;
      const { failure, said, used } = last;
      const usage = used !== undefined ? { usage: used } : {};
      if (failure === undefined) return record.told({ kind: "try_failed", connection: connection.name, model: model.id, failure: "redirected", tries: record.tries, retries: 0, retried: false, ...usage });
      record.told({ kind: "try_failed", connection: connection.name, model: model.id, failure: failure.kind, tries: record.tries, retries, retried: wait !== undefined, ...(failure.status !== undefined ? { status: failure.status } : {}), ...(said !== undefined ? { said } : {}), ...(wait !== undefined ? { wait } : {}), ...(failure.asked !== undefined ? { asked: failure.asked } : {}), ...usage });
    };
    try {
      // pi-ai's engine of tries for a whole call, its decision the user's: a failure is made again where its kind is switched on and a try is left, after the wait the settings give, on the layer's clock.
      const answer = await retryAssistantCall(one, { enabled: true, maxRetries: Math.max(terms.refusals, connection.retries ?? terms.retries), baseDelayMs: terms.wait }, signal, {
        decide: (_answer, attempt) => {
          const last = failed;
          if (last?.failure === undefined) return undefined;
          const tried = attempt - 1;
          const retries = retriesOf(terms, last.failure, connection.retries);
          const wait = retried(terms, last.failure, tried, retries) ? retryWait(terms, tried, last.failure.asked) : undefined;
          tell(last, retries, wait);
          return wait;
        },
        sleep: sleepOn(deps),
      });
      if (ended !== undefined) return ended;
      // A stop during a wait between tries: nothing more is sent.
      if (answer.stopReason === "aborted" || failed === undefined) return fail({ code: "stopped" }, "aborted");
      // The last try, where the engine had no try left to ask about it.
      if (!failed.told) tell(failed, failed.failure === undefined ? 0 : retriesOf(terms, failed.failure, connection.retries));
      const { failure, said } = failed;
      if (failure === undefined) return fail({ code: "redirected", connection: connection.name });
      if (failure.status === 429 && failure.kind === "credit" && failure.asked !== undefined && failure.asked > terms.most) {
        deps.cooldowns?.note(cooldownKey, deps.now(), failure.asked, said ?? "");
      }
      return fail({ code: "failed", connection: connection.name, model: model.id, kind: failure.kind, tries: record.tries, ...(failure.status !== undefined ? { status: failure.status } : {}), ...(said !== undefined ? { said } : {}) });
    } finally {
      taken.hold.settle(spentTokens);
    }
  }
}

/** The connection named for pictures, by its id or its name, and its kind; or why it draws nothing. */
async function pictureConnection(deps: CallDeps, named: string): Promise<{ connection: Connection; kind: ProviderKind } | DrawFailure> {
  const connections = await deps.book.connections();
  const connection = connections.find((c) => c.id === named) ?? connections.find((c) => c.name === named);
  if (connection === undefined) return { code: "connection_gone", connection: named };
  const kind = kindOf(connection.provider);
  if (kind === undefined || !kindDraws(deps, kind)) return { code: "draws_none", connection: connection.name, provider: connection.provider };
  return { connection, kind };
}

/** The image model a connection draws with: pi's catalogue's, or, for one it does not list, one made on the API `pictures.api` names among those its provider's models speak. */
function pictureModel(deps: CallDeps, connection: Connection, kind: ProviderKind, id: string, api: string | undefined): ImageModel<ImageApi> | DrawFailure {
  const listed = deps.pi.getModelOfType("image", providerIdOf(connection.id), id);
  if (listed !== undefined) return listed;
  const apis = pictureApis(deps, kind);
  // The player named no way it is spoken to, or one its provider does not speak (`api`).
  if (api === undefined || !apis.includes(api)) return { code: "unknown_model", connection: connection.name, model: id, apis, ...(api !== undefined ? { api } : {}) };
  // Nothing is known of it but its id and the way it is spoken to: no price (its provider's bill stands where it gives one), and pictures given to draw from are sent for its provider to take or refuse.
  const address = deps.pi.getProvider(kind.id)?.baseUrl ?? "";
  return { type: "image", id, name: id, api, provider: providerIdOf(connection.id), baseUrl: kind.takesAddress ? (connection.baseUrl ?? address) : address, input: ["text", "image"], output: ["image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
}

/**
 * How a picture is drawn: the scope whose settings it is made under, its session (the provider's key for it, `sessionKey`), who hears of its
 * waits and tries, and who is handed, once it ends, what its tries spent in pi-ai's own report with the model it was asked of (`provider/modelId`), for Pi's ledger.
 */
export interface DrawCall {
  scope: Scope | UserScope;
  sessionId?: string;
  /** The span it is made in, where it is made in one (a tool call of a run on a seat that keeps telemetry): pi-ai's span of the call (`pi.ai.request`) goes under it. */
  telemetry?: ImagesOptions["telemetry"];
  told?(event: DrawEvent): void;
  spent?(usage: PiUsage, model: string): void;
}

/** A picture drawn on the user's connection for pictures (`ModelsApi.draw`, and the tool `picture_draw`): see the head of this file. */
export async function draw(deps: CallDeps, ask: DrawAsk, call: DrawCall, signal?: AbortSignal): Promise<Drawn> {
  const settings = await deps.settings(call.scope);
  const set = settings.pictures;
  if (set.connection === undefined || set.model === undefined) return { status: "none" };
  const found = await pictureConnection(deps, set.connection);
  if ("code" in found) return { status: "failed", failure: found };
  const { connection, kind } = found;
  const model = pictureModel(deps, connection, kind, set.model, set.api);
  if ("code" in model) return { status: "failed", failure: model };
  if ((ask.from ?? []).length > 0 && !model.input.includes("image")) return { status: "failed", failure: { code: "takes_no_pictures", connection: connection.name, model: model.id } };
  const record: PictureCall = { settings, told: call.told ?? (() => {}), spent: emptyUsage(), tries: 0 };
  const input: ImagesContext["input"] = [{ type: "text", text: ask.prompt }, ...(ask.from ?? []).map((picture): ImageContent => ({ type: "image", data: Buffer.from(picture.data).toString("base64"), mimeType: picture.mimeType }))];
  const aspectRatio = ask.aspectRatio ?? set.aspectRatio;
  const answer = await deps.pi.generateImages(model, { input }, {
    ...(signal !== undefined ? { signal } : {}),
    ...(call.sessionId !== undefined ? { sessionId: call.sessionId } : {}),
    ...(call.telemetry !== undefined ? { telemetry: call.telemetry } : {}),
    ...(aspectRatio !== undefined ? { aspectRatio } : {}),
    ...(set.size !== undefined ? { size: set.size } : {}),
    [PICTURE_CALL]: record,
  } as ImagesOptions);
  // Under the model it was asked of, as pi's ledger keys a conversation's requests.
  if (record.piSpent !== undefined) call.spent?.(record.piSpent, `${providerIdOf(connection.id)}/${model.id}`);
  const usage = record.tries > 0 ? { usage: record.spent } : {};
  if (record.failure !== undefined) return { status: "failed", failure: record.failure, ...usage };
  // pi-ai answered before the connection's provider was reached (it holds no provider for the connection): nothing was sent.
  if (answer.stopReason !== "stop") return { status: "failed", failure: signal?.aborted === true ? { code: "stopped" } : { code: "connection_gone", connection: connection.name }, ...usage };
  const pictures: DrawnPicture[] = answer.output.flatMap((part) => (part.type === "image" ? [{ data: Buffer.from(part.data, "base64"), mimeType: part.mimeType }] : []));
  const said = answer.output.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n").trim();
  return { status: "drawn", connection: connection.name, model: model.id, pictures, ...(said !== "" ? { said } : {}), usage: record.spent };
}
