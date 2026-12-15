// Models (§13.2): RPH's model layer calls every provider through pi-ai, on the user's connections.
// The host keeps two documents for each user (`ModelsPort`): his connections, and their secrets. The
// layer holds the rules (what a connection may say, keys kept only with their server, sign-in
// tokens pi-ai refreshes); the host persists. The host reaches the layer through `ModelsApi`, so no
// host code ever calls a model itself (§4.1, §18.4). Every document is one user's and every call
// names the user it acts for (READINGS R-52; Appendix B: every table carries the user): one user's
// connections, keys and sign-ins are never listed, used or changed for another.

import type { Effort, Scope, Usage, UserScope } from "./common";
import type { CallFailureKind } from "./trace";
import type { JsonObject, JsonValue } from "./json";
import type { PromptMessage } from "./prompt";

/** How a connection signs its calls: with its own key, with the sign-in to its provider, or with nothing (a local server that asks for none). */
export type ConnectionAuth = "key" | "signin" | "none";

/**
 * How an agent's tools are offered to its model, as its definition's `tools_as:` says: natively
 * until the model's connection refuses them, then as text for `calls.toolRefusalMinutes` (`auto`,
 * the default); always natively, a refusal failing the call (`native`); or always as text, from
 * `.prompts/tools-as-text.md` (`text`).
 */
export type ToolsAs = "auto" | "native" | "text";

/** A model's figures as entered or reported: its context window and its longest answer, in tokens, whether it takes pictures, audio and video, and its price. */
export interface ModelLimitsEntry {
  contextWindow?: number;
  maxTokens?: number;
  pictures?: boolean;
  audio?: boolean;
  video?: boolean;
  /** Its price, in US dollars per million tokens (pi-ai's `Model["cost"]`): tokens sent, tokens written, and, where given, tokens the cache read and wrote (none given: nothing). */
  cost?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
}

/** A connection as the layer keeps it. */
export interface StoredConnection {
  id: string;
  name: string;
  /** The provider kind the layer offers (`anthropic`, `deepseek`, `openai-compatible`, …). */
  provider: string;
  auth: ConnectionAuth;
  /** Where its calls go instead of the provider's own address: a compatible server's, or a proxy's. */
  baseUrl?: string;
  /** The API a compatible server speaks, where it may speak more than one. */
  api?: string;
  /**
   * What a connection of its provider gives beside its key, by the name pi-ai keeps each under
   * (`CLOUDFLARE_ACCOUNT_ID`): an account's or a gateway's id. Never a secret. Absent when its
   * provider asks for none.
   */
  settings?: Record<string, string>;
  /** Its model, for an agent whose definition names none. */
  model?: string;
  /** Its own effort, for an agent that names none. */
  effort?: Effort;
  /**
   * The headers every call on it sends, by name alone. Their values are credentials, kept with the
   * secrets (`SecretsDoc.headers`); a header with no value there is not sent. A document saved
   * before, each value beside its name (`{ name: value | null }`), is still read, and its values
   * move to the secrets at the layer's next save.
   */
  headers?: string[];
  /** It takes one tool call per answer. */
  serialTools?: true;
  /** Message threads are on. Off unless set: every request then carries everything it is about. */
  messageThreads?: true;
  /** How many times a failed call on it is made again, whenever in the call it failed (a request passed through with no turn: only before any answer came), standing over `calls.retries`, which holds when absent. */
  retries?: number;
  /** What the user entered as each model's limits, by model id (§13.3, Y33: an override per connection). */
  limits?: Record<string, ModelLimitsEntry>;
  /** What the connection's server reported as each model's limits, by model id. */
  reported?: Record<string, ModelLimitsEntry>;
}

/** The connections document: every connection, and which one is the default. */
export interface ConnectionsDoc {
  v: 1;
  default: string | null;
  connections: StoredConnection[];
}

/** A provider sign-in's tokens, as pi-ai keeps them fresh. */
export interface SignInToken {
  type: "oauth";
  access: string;
  refresh: string;
  expires: number;
  [field: string]: JsonValue;
}

/**
 * The secrets document: each connection's key by connection id, each sign-in by provider, each
 * connection's header values, beside them the place they were given for, and this installation's id
 * for the providers that ask for one.
 */
export interface SecretsDoc {
  v: 1;
  keys: Record<string, string>;
  signins: Record<string, SignInToken>;
  /** Each connection's header values: by the connection's id, then by the header's name. Absent when no connection has one. */
  headers?: Record<string, Record<string, string>>;
  /**
   * Where each connection's key and header values were given for, by the connection's id: its
   * provider and its address, origin and path, in the layer's own form (`placeOf` in RPH's helpers).
   * A connection whose document now names another place, or whose values have no place here, keeps
   * them and sends them nowhere until the host's switches have the connection on at its place
   * (§16; READINGS R-53). Absent when no connection has a key or a header's value.
   */
  places?: Record<string, string>;
  /**
   * The secrets his HTTP tools and MCP servers send, by the name their files give (C4): a file names
   * the secret and never holds its value, so no value is ever in the tree (§16). Absent when none is set.
   */
  tools?: Record<string, string>;
  /**
   * His MCP servers' sign-ins, by `mcp__<server>|<address>` (pi-mcp's `mcpNamespace` of the server's name, then
   * its address): what pi-mcp keeps of each (`McpOAuthState`: the tokens, the client it registered, the
   * discovery, an open flow's verifier). Absent when none is kept.
   */
  servers?: Record<string, JsonValue>;
  device?: string;
}

/**
 * Where the host keeps each user's two documents. Storage only: keep each document whole as last
 * given for the user `scope` names and give it back, never another user's. RPH writes one at a
 * time. The connections may live in the user's own config file, and a hand edit there is honoured:
 * RPH reads them through this port whenever it needs them and keeps nothing of them past a turn.
 * Keys and header values are never in the connections document. The secrets are written so a reader
 * never meets half a file, readable by the user alone, and never in the agents' file tree, a
 * transcript or a page (§16).
 */
export interface ModelsPort {
  /** The user's connections document as last saved or as he edited it, as it comes (the layer checks it); null when there is none. */
  loadConnections(scope: UserScope): Promise<unknown>;
  saveConnections(scope: UserScope, doc: ConnectionsDoc): Promise<void>;
  /** The user's secrets document as last saved, as it comes; null when none was ever saved. */
  loadSecrets(scope: UserScope): Promise<unknown>;
  saveSecrets(scope: UserScope, doc: SecretsDoc): Promise<void>;
  /**
   * False: the secrets document this port gives is never to be written. A script fills it in memory
   * from its environment, each key with the place it is for, and the layer keeps every change of it
   * in memory alone, its places too: `saveSecrets` is never called (C27).
   */
  secretsWritten?: false;
}

// ---------------------------------------------------------------- what the host calls

/** A connection as the Connections page shows it: never a key's or a header's value. */
export interface ConnectionView extends Omit<StoredConnection, "headers"> {
  /** Its headers by name, and whether each has a value. */
  headers?: { name: string; set: boolean }[];
  default: boolean;
  /**
   * Whether a key is set, and whether it waits: a key, or a header's value, given for another place
   * than the connection now goes to, or kept with no place, is sent nowhere until the host's
   * switches have the connection on there (§16). Null for a connection that signs with no key. No
   * character of a key is ever in it.
   */
  key: { set: boolean; waiting: boolean } | null;
  /** For a connection that signs in: whether the sign-in holds. */
  signedIn?: boolean;
}

/**
 * A connection to save, whole: with the `id` of one that exists it replaces that one, and a field
 * left out (or null) is cleared; without an `id` it adds one. `headers` is the one exception: absent
 * keeps the stored headers.
 */
export interface ConnectionInput {
  id?: string;
  name: string;
  provider: string;
  auth: ConnectionAuth;
  baseUrl?: string | null;
  api?: string | null;
  /** What its provider asks beside the key (`ProviderOffer.settings`), by name. Null clears them. */
  settings?: Record<string, string> | null;
  model?: string | null;
  effort?: Effort | null;
  /** Absent: the stored headers stay. Null: all are taken away. A record: exactly these, a text setting a value and null keeping the stored one. */
  headers?: Record<string, string | null> | null;
  serialTools?: boolean | null;
  messageThreads?: boolean | null;
  retries?: number | null;
  /** The user's limits for its models, by model id. Null clears them. */
  limits?: Record<string, ModelLimitsEntry> | null;
}

/** A provider the Connections page offers: pi-ai's, or a compatible server of the user's own. */
export interface ProviderOffer {
  id: string;
  name: string;
  auth: ConnectionAuth[];
  apis: string[];
  /** A connection of it must give its address: a compatible server, or a provider with none of its own (Azure). */
  needsBaseUrl: boolean;
  /** It makes embeddings (`ModelsApi.embed`), for a connection of it that signs with a key or with nothing: one signed in makes none. */
  embeds: boolean;
  /** It draws pictures (`ModelsApi.draw`, the tool `picture_draw`): pi's catalogue lists image models of it. */
  draws: boolean;
  /** It answers a rule's question as a classifier (`rules.classifier.*`): pi's catalogue lists classifier models of it, and its provider classifies. */
  classifies: boolean;
  /** It writes: an agent runs on a connection of it. One that does not (a provider of classifiers alone) lists its classifiers as its models, is tested by a classification, and is refused where an agent's connection is asked (`writes_none`). */
  writes: boolean;
  /** What a connection of it that signs with a key gives beside the key, in the order the page asks it. */
  settings: ProviderSetting[];
}

/** A value a provider asks beside a key, as pi-ai's own setup asks it, with the layer's words for it. */
export interface ProviderSetting {
  /** The name pi-ai keeps it under, and the key of `StoredConnection.settings`. */
  name: string;
  /** Its name and what it is, in words; its `name` where the layer has none for it. */
  label: string;
  about?: string;
}

/** The Connections page's list. */
export interface ConnectionList {
  connections: ConnectionView[];
  default: string | null;
  providers: ProviderOffer[];
}

/** A connection test's outcome: how long it took, and the model that answered or the provider's words. */
export type ConnectionTest = { ok: true; ms: number; model: string } | { ok: false; ms: number; error: string };

/** Which kind of model a picker asks a connection for: chat models (the default), picture models, classifier models, or embedding models. */
export type ModelListPurpose = "chat" | "picture" | "classifier" | "embedding";

/** An unsaved or edited connection draft to preview models for before saving. */
export interface ModelPreviewAsk {
  provider: string;
  /** Optional existing connection id or name being edited (reuses its stored secret ONLY when provider and baseUrl match the stored connection). */
  connection?: string | null;
  auth?: ConnectionAuth;
  baseUrl?: string | null;
  api?: string | null;
  key?: string | null;
}

/** A model a connection offers, for a picker. */
export interface ModelChoice {
  /** Effective output token limit for this choice. Both fields are absent when unknown. */
  maxReply?: number;
  maxReplySource?: "override" | "provider" | "catalog";
  id: string;
  name: string;
  /** Thinking effort levels supported by this model when known (empty array if it takes none; omitted when unknown so all efforts remain available). */
  efforts?: readonly Effort[];
}

/**
 * Vectors made on the user's embedding connection (C-M6; the settings `embedding.connection` and
 * `embedding.model`, at the levels every chat shares): one per text, in the order given, with the
 * connection and the model that made them. `none`: no embedding connection is set, so nothing is
 * searched by meaning. `failed`: the one set can't make them (gone, its provider offers none, no
 * model named, its key waits) or its provider failed; `words` say what to do, with no secret in them.
 */
export type Embedded =
  | { status: "embedded"; connection: string; model: string; vectors: number[][] }
  | { status: "none"; words: string }
  | { status: "failed"; words: string };

/** Why a call on a connection could not be signed, or was refused a redirect: the connection is gone, its key or headers wait on the host's switches, the secrets could not be read, it has no key, its sign-in is not there, could not be renewed or kept. `writes_none`: an agent's call was asked of a connection whose provider writes nothing (it only classifies). */
export type UnmadeCode = "connection_gone" | "connection_waits" | "secrets_unread" | "no_key" | "no_signin" | "signin_unrenewed" | "signin_store" | "redirected" | "writes_none";

/** A picture asked of the user's picture connection (`pictures.connection`, `pictures.model`). */
export interface DrawAsk {
  prompt: string;
  /** Pictures to draw from, in order: an edit, a variation, a likeness. */
  from?: readonly { data: Uint8Array; mimeType: string }[];
  /** Sent to the provider unchanged ("16:9"); absent: `pictures.aspectRatio`, else the model's own. */
  aspectRatio?: string;
}

/** A picture as drawn: its bytes, the type they are, and its size in pixels where it could be read. */
export interface DrawnPicture {
  data: Uint8Array;
  mimeType: string;
  width?: number;
  height?: number;
}

/**
 * Why no picture came, as a code and its data; the host words it. `connection_gone`: the connection
 * named for pictures is not among his. `draws_none`: its provider draws no pictures in pi. `unknown_model`:
 * pi's list holds no such image model of its provider, and `pictures.api` names none of `apis`, the image
 * APIs its provider declares, which could be named: it names none, or one its provider does not speak
 * (`api`). `takes_no_pictures`: pictures to draw from were given
 * to a model that takes none. An `UnmadeCode`: the call could not be signed. `too_big`: the prompt is
 * more than the connection's whole minute takes. `failed`: the provider failed, as `kind` says, after
 * `tries` tries, `said` its own words where it gave any. `no_picture`: it answered with no picture,
 * `said` the model's own text where it wrote any. `stopped`: the caller's signal stopped it.
 */
export type DrawFailure =
  | { code: "draws_none"; connection: string; provider: string }
  | { code: "unknown_model"; connection: string; model: string; apis: string[]; api?: string }
  | { code: "takes_no_pictures"; connection: string; model: string }
  | { code: UnmadeCode; connection: string }
  | { code: "too_big"; connection: string; max: number; value: number }
  | { code: "failed"; connection: string; model: string; kind: CallFailureKind; status?: number; said?: string; tries: number }
  | { code: "no_picture"; connection: string; model: string; said?: string; tries: number }
  | { code: "stopped" };

/**
 * Pictures drawn on the user's picture connection (`ModelsApi.draw`). `none`: no connection or no model is
 * named for pictures, so nothing was drawn or spent. `failed`: why none came. `said`: text the model wrote
 * beside its pictures. `usage` is what the call cost, its failed tries included, where anything was spent.
 */
export type Drawn =
  | { status: "drawn"; connection: string; model: string; pictures: DrawnPicture[]; said?: string; usage: Usage }
  | { status: "none" }
  | { status: "failed"; failure: DrawFailure; usage?: Usage };

/**
 * Why a rule's question was not answered by the classifier named for rules' questions (`rules.classifier.*`), as a
 * code and its data; the host words it. The question then goes to the judging model. `part`: the classifier's part,
 * `.prompts/classifier.md`, is missing or switched off. `classifies_none`: the connection's provider classifies
 * nothing in pi. `unknown_model`: pi's list holds no such classifier model of its provider, and `rules.classifier.api`
 * names none of `apis`, the classifier APIs its provider declares (it names none, or `api`, one its provider does not
 * speak), or names one of them where no address is known to send it to; nothing is sent, and no call is counted. An
 * `UnmadeCode`: the call could not be signed, or the connection is gone. `too_long`: the text judged is
 * past the classifier's window (`window`), by the one count (`tokens`). `too_big`: it is more than the connection's
 * whole minute takes. `failed`: the provider failed, as `kind` says, after `tries` tries, `said` its own words where
 * it gave any. `no_answer`: it answered with no answer to the question (a refusal among them), or with how likely yes is
 * past 0 to 1 (`probability`, as it gave it), after `tries` tries.
 * `stopped`: the run's signal stopped it, and the question goes nowhere.
 */
export type ClassifyFailure =
  | { code: "part" }
  | { code: "classifies_none"; connection: string; provider: string }
  | { code: "unknown_model"; connection: string; model: string; apis: string[]; api?: string }
  | { code: UnmadeCode; connection: string }
  | { code: "too_long"; connection: string; model: string; window: number; tokens: number }
  | { code: "too_big"; connection: string; max: number; value: number }
  | { code: "failed"; connection: string; model: string; kind: CallFailureKind; status?: number; said?: string; tries: number }
  | { code: "no_answer"; connection: string; model: string; tries: number; probability?: number }
  | { code: "stopped" };

/**
 * Where a figure of a model came from: the user's entry; pi's catalogue as pinned; `earlier`, what an
 * earlier catalogue of pi's said of a model the pinned one no longer lists (its last known figures:
 * the model is no longer among those pi lists); the connection's server.
 */
export type ModelFigureSource = "user" | "pi" | "earlier" | "connection";

/** One limit of a model, in tokens, and where it came from. */
export interface ModelLimit {
  tokens: number;
  from: ModelFigureSource;
}

/** Whether a model takes pictures, and where that came from. */
export interface ModelPictures {
  takes: boolean;
  from: ModelFigureSource;
}

/** Whether a model takes audio, or video, and where that came from: pi's catalogue says neither, so the user's entry or the connection's server. */
export interface ModelMedia {
  takes: boolean;
  from: "user" | "connection";
}

/** A model's price, in US dollars per million tokens of each kind (pi-ai's `Model["cost"]`), and where it came from. */
export interface ModelCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  from: ModelFigureSource;
}

/** A figure of a model the Connections page asks for where nobody has given it. */
export type ModelFigure = "contextWindow" | "maxTokens" | "pictures";

/**
 * A model's limits as RPH uses them (§13.3, Y33), each found on its own: the user's entry, else
 * pi's catalog as pinned, else an earlier catalog of pi's for a model the pinned one no longer lists
 * (`earlier`), else what the connection's server reported. Null: nobody knows it, so the page asks
 * (§18.1 row 0.10); none is assumed. A model nobody has said takes pictures is not known to (C26):
 * RPH leaves no picture out by itself, and the host leaves them out of what it gives that agent.
 * Whether it takes audio and video is the user's entry, else the server's report, and is not asked
 * for: a request passed through that carries one the model is said to take none of is refused,
 * named (READINGS R-100); one nobody has said anything of goes.
 */
export interface ModelLimits {
  contextWindow: ModelLimit | null;
  maxTokens: ModelLimit | null;
  pictures: ModelPictures | null;
  audio: ModelMedia | null;
  video: ModelMedia | null;
  /** Its price, found as the figures above are; null where nobody gives one, and its calls are not priced. */
  cost: ModelCost | null;
  /** The figures nobody has given, in this order: the ones the page asks for. */
  asked: ModelFigure[];
}

/** A provider RPH can sign in to: the id of one the Connections page offers whose `auth` holds `signin`. */
export type SignInProvider = string;

/** A sign-in started: the flow, the address the user opens, what he gives back, and what to know first. */
export interface SignInStart {
  flow: string;
  /** Where he signs in, or where he enters `code`. */
  url: string;
  /**
   * What he pastes back to finish it (`finish`): the code the provider shows, or the address his
   * browser ended at. Null: nothing; the flow finishes by itself once he has signed in at `url`,
   * and `state` says when.
   */
  paste: "code" | "address" | null;
  /** The code he enters at `url`, for a sign-in that gives one. */
  code?: string;
  note: string;
}

/** Where a provider's sign-in stands. */
export interface SignInState {
  provider: SignInProvider;
  signedIn: boolean;
  /** Until when its token holds (RPH renews it when a call needs it); null when not signed in. */
  until: number | null;
  /** The flow open for it, if one is. */
  flow: string | null;
  /** Why its last flow ended without signing in, for a while after; null otherwise. */
  ended: string | null;
}

export interface SignInApi {
  start(provider: SignInProvider): Promise<SignInStart>;
  /** Finishes a flow with what the user pasted back; resolves once signed in, or rejects with why not. */
  finish(flow: string, code: string): Promise<SignInState>;
  cancel(flow: string): Promise<void>;
  /** Forgets a provider's tokens. */
  out(provider: SignInProvider): Promise<void>;
  state(provider: SignInProvider): Promise<SignInState>;
}

/**
 * A request that is not a turn (§4.2 "Every request RPE can receive": titles, summaries, quiet
 * generations, anything another extension sends), passed on untouched: its body as the provider
 * endpoint received it, on the connection the host names (null: the default).
 */
export interface PassRequest {
  connection: string | null;
  body: JsonObject;
}

/** A passed request's answer, whole. */
export interface PassResult {
  content: string;
  reasoning?: string;
  toolCalls?: { id: string; name: string; args: JsonValue }[];
  /** How the call ended, as the provider said (`stop`, `length`, `tool_calls`, …). */
  finishReason: string;
  model?: string;
  usage: Usage;
}

/**
 * Why a passed request has no answer: no connection to send it on; something in it the connection
 * cannot carry (never sent with a part dropped); the provider's failure; or the signal stopped it.
 * `detail` holds the provider's or the layer's own words, and is absent where there are none.
 */
export interface PassError {
  code: "no-connection" | "not-carried" | "provider" | "stopped";
  detail?: string;
  /**
   * Set wherever `code` is `provider`: the kind of failure the layer judged the call's last try to
   * have ended in, as `call_failed` names it for an agent's call. A host words it for its user in its
   * own files. An answer its provider cut to fit, with nothing written, is `too-long`.
   */
  failure?: CallFailureKind;
}

/** Where a passed request's answer goes as it streams. It ends with exactly one `finish` or one `error`. */
export interface PassSink {
  content(delta: string): void;
  reasoning(delta: string): void;
  finish(result: PassResult): void;
  error(e: PassError): void;
}

/**
 * The host's way to the layer: the Connections page, sign-ins, each model's limits, and requests
 * passed through. Each member names first the user it acts for, and works on his documents alone: a
 * connection's id is his own, and so is which connection is his default.
 */
export interface ModelsApi {
  list(user: string): Promise<ConnectionList>;
  /**
   * Adds or changes a connection of the user's: the owner's own act, on his press (C27). `key`: a new
   * key; null takes it away; absent keeps it. `id`: the id a new connection is made under (one copied
   * from elsewhere keeps its id there); refused, named, where one of his connections has it already,
   * or where `input` names a connection to change.
   */
  save(user: string, input: ConnectionInput, key?: string | null, id?: string): Promise<ConnectionView>;
  remove(user: string, id: string): Promise<void>;
  setDefault(user: string, id: string | null): Promise<void>;
  /** One tiny call on the user's connection. */
  test(user: string, id: string, signal?: AbortSignal): Promise<ConnectionTest>;
  /** The models a connection of the user's (by id, name, `"default"`, or null for his default) or an unsaved draft (`ModelPreviewAsk`) offers: its chat models (with no `of` or `of: "chat"`, merged from live `/models` and pi's catalogue with supported `efforts`; none for a provider that writes nothing), its image models (`of: "picture"`), its classifier models (`of: "classifier"`), or its embedding models (`of: "embedding"`). */
  models(user: string, connection: string | null | ModelPreviewAsk, of?: ModelListPurpose): Promise<ModelChoice[]>;
  /** A model's limits as RPH uses them; the connection's own model when `model` is absent. */
  limits(user: string, connection: string | null, model?: string): Promise<ModelLimits>;
  /**
   * The tokens of a prompt going to a connection of the user's (null: his default) in a chat (C-M7),
   * counted as RPH counts its own calls' prompts before a provider does: at the ratio of characters
   * to tokens that connection's own reports of its last calls show (`tokens.ratioCalls`), and at the
   * chat's `tokens.charsPerToken` until it has reported. Rejects, in words that say what to do, where
   * the connection can't be used.
   */
  count(scope: Scope, connection: string | null, prompt: readonly PromptMessage[]): Promise<number>;
  /**
   * The vectors of `texts` for a search by meaning (§9.4, §10.5; C-M6), made on the user's embedding
   * connection through the layer, so a host never calls a model to build its index. Sent in batches
   * of `embedding.batch` under the rules every call keeps: no redirect followed, a key only to its
   * place, the provider wait, a call that met nothing or 429 or 5xx made again, its connection's throttle.
   */
  embed(user: string, texts: readonly string[], signal?: AbortSignal): Promise<Embedded>;
  /**
   * Draws on the user's picture connection (`pictures.connection`, `pictures.model`, at the levels every
   * chat shares): one call of pi-ai's, held to the connection's throttle, signed as every call on it is,
   * each try waited on no longer than `pictures.waitSeconds`, made again as a failed call is. Nothing is
   * kept: the host keeps what it is given, and its cost is the host's to count.
   */
  draw(user: string, ask: DrawAsk, signal?: AbortSignal): Promise<Drawn>;
  /** The user's sign-ins: their tokens are his alone. */
  signIn(user: string): SignInApi;
  /** Passes a request through to the user's connection and streams the answer to `sink`. Resolves after `finish` or `error`. */
  pass(user: string, request: PassRequest, sink: PassSink, signal: AbortSignal): Promise<void>;
  /** The names of the secrets set for his tools and servers (C4), sorted; never a character of a value. */
  toolSecrets(user: string): Promise<string[]>;
  /** Sets the secret of a name for his tools and servers, or (null) takes it away: the owner's own act, on his press (C4). */
  setToolSecret(user: string, name: string, value: string | null): Promise<void>;
}
