// One user's connections and their secrets, kept through the host (`ModelsPort`) in two documents
// that are his alone: every read and write names him (READINGS R-52), and the layer keeps a book for
// each user it acts for (index.ts), so nothing of one user's reaches another's.
// The connections document holds each connection (its provider, how it signs its calls, its address,
// model and effort, the names of the headers its calls send, whether it takes one tool call per
// answer, whether its Anthropic calls keep a message thread, how many times a failed call is made
// again, what the user entered of its models' limits and what its server reported of them) and which
// one is the default. The secrets document holds what is a credential: each connection's key and its
// headers' values, by the connection's id; the sign-ins' tokens, by provider; and this installation's
// id. A connections document saved the old way, the headers' values in it, is read as it is and moved
// on its next save.
//
// The connections may live in the user's own config file, where a hand edit is honoured: their
// document is read again when a turn starts (`refresh`) and immediately before every save, and a save
// writes the document as it was just read with its own change, so that nothing of a hand edit is
// written over with an older copy; an entry the book can't read goes back as it came. A document that
// can't be read is said in words, once in the log; the connections last read well stay in use, and a
// save is refused rather than written over it: a hand edit gone wrong costs the user a fix, not their
// connections. A connection in it that a save would refuse is left out, with a line in the log that
// says why, though never for a key's length, which only a save checks. The secrets are the book's
// own: read once and kept, each change written whole. Every read and write runs after the one before,
// so the last change always lands last.
//
// What was stored for one server goes to no other (§16; READINGS R-53). A connection's key and its
// headers' values are kept beside the place they were given for (`placeOf`: its provider and its
// address's origin and path), and go only there. A connection that now goes elsewhere, by a save or
// by hand, while the host ran or while it was stopped, and one whose key and values were kept before
// places were, keeps them and sends them nowhere: the host's switches are asked for the connection
// at its place, and once it is on there they go, and that place is recorded. A save that gives a key
// or a value for a connection's new place lets go of what it doesn't give again of the old one; what
// a server reported stays only while the connection goes to that server; a new connection starts
// with only what it is given, whatever was kept under its id before. A connection that signs in goes
// to its provider's own address, as does one of a provider whose calls can't be kept from following a redirect (Bedrock's, kinds.ts); an address
// holds no name or password. A save refuses a key shorter than `calls.minSecretChars`, from which length
// a secret is taken out of a server's words wherever it stands (words.ts); a header's value may be
// any length.
//
// A host may mark its secrets document as not to be written (a script's, filled in memory from its
// environment with each key's place): every change of it is then kept in memory alone.
//
// The sign-ins' tokens are pi-ai's to keep fresh: they reach it through a `CredentialStore` over
// the same secrets, whose `modify` runs one change of a provider's sign-in at a time and saves it
// before the next begins. pi-ai refreshes a token inside it and looks again once it holds it, so two
// calls that find a token expired at once refresh it once, and the token a refresh rotated is saved
// before anything can use the old one again.

import type { Credential, CredentialStore, OAuthCredential } from "@earendil-works/pi-ai";
import type { ConnectionInput, ConnectionsDoc, Effort, JsonObject, ModelLimitsEntry, ModelsPort, SecretsDoc, SignInToken, StoredConnection, Switchable, UserScope } from "../contract";
import { MODELS } from "../harness/settings/models";
import { isRecord } from "../contract/json";
import { isTokenCount, own } from "./json";
import type { ProviderKind } from "./kinds";
import { askedBeside, holdsSerial, keyWayOf, kindOf, readEveryKeyWay, settingWordsOf, settingsAddress } from "./kinds";
import { placeOf } from "./place";
import { errorWords, settingWords } from "./words";

/** The documents' format: one of another is read as no book, with words that say so. */
const FORMAT = 1;

const LEVELS: readonly Effort[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

// The host's own words are never passed on for a document: they may quote a key or a header's value.
const NOT_READ = "The saved connections couldn't be read: fix what keeps them.";
const NOT_A_LIST = "The saved connections aren't a list this build reads: fix or remove them.";
const NOT_WRITTEN = "The connections couldn't be saved: fix what keeps them.";
const SECRETS_NOT_WRITTEN = "The keys and sign-ins couldn't be saved: fix what keeps them.";
/** Said after the words of a connections document that can't be read, while the connections read before it are in use. */
const LAST_READ_USED = "Until then, the connections as last read are used.";

/** What of a connection's secrets is kept, in words: its key, its headers' values, or both, with the words that go with it. */
interface HeldWhat {
  noun: string;
  be: "was" | "were";
  it: "it" | "them";
}

/** The line of the log for a connection whose key or headers' values wait at its place (see `Held`). */
function heldNote(name: string, what: HeldWhat, held: { was: string | null }): string {
  return held.was === null
    ? `the ${what.noun} of the saved connection "${name}" ${what.be} kept before the place ${what.it} ${what.be} given for was recorded: nothing of ${what.it} is sent until the connection is switched on at its place from the server's command line`
    : `the ${what.noun} of the saved connection "${name}" ${what.be} given for another provider or address than it now goes to: kept, and sent nowhere until the connection is switched on there from the server's command line`;
}

/** The words a call on such a connection ends in: nothing of it was sent. */
function waitWords(name: string, what: HeldWhat, held: { was: string | null }): string {
  return held.was === null
    ? `The ${what.noun} of the connection "${name}" ${what.be} kept before the place ${what.it} ${what.be} given for was recorded, so the call wasn't made: nothing of ${what.it} is sent until the connection is switched on at its place from the server's command line.`
    : `The connection "${name}" now goes to another provider or address than its ${what.noun} ${what.be} given for, so the call wasn't made: nothing of ${what.it} is sent until the connection is switched on there from the server's command line.`;
}

/**
 * A connection as the layer uses it: as its document keeps it, with each header's value from the
 * secrets (null for one that has none, which is not sent until it is given again).
 */
export type Connection = Omit<StoredConnection, "headers"> & { headers?: Record<string, string | null> };

interface Secrets {
  keys: Record<string, string>;
  /** Each connection's header values, by its id, then by the header's name. */
  headers: Record<string, Record<string, string>>;
  /** Where each connection's key and headers' values were given for, by its id (`placeOf`). */
  places: Record<string, string>;
  signins: Record<string, SignInToken>;
  /** The secrets his tools and servers send, by the name their files give (C4). */
  tools: Record<string, string>;
  /** His MCP servers' sign-ins, by `mcp__<server>|<address>`: what pi-mcp keeps of each (`SecretsDoc.servers`). */
  servers: Record<string, JsonObject>;
  device?: string;
}

/** The connections as their document holds them, read well: the ones a call may use, and which is the default. */
interface Kept {
  connections: Connection[];
  default: string | null;
}

/** The connections document as last read well: every entry as it came, the book able to read it or not. */
interface Given {
  entries: unknown[];
  default: string | null;
}

/** A read of the connections document. */
interface Read {
  given: Given;
  /** The connections it holds that the book can read, each header with the value the document itself gives (saved the old way), else none. */
  connections: Connection[];
  /** What was left out, and why: a line of the log each. */
  notes: string[];
}

export interface BookDeps {
  store: ModelsPort;
  /** The user whose documents these are. */
  scope: UserScope;
  log(text: string): void;
  /** Whether the host's switches have a thing on (§16): asked for a connection whose key and headers' values were given for another place than it goes to, or kept with no place. */
  switchedOn(thing: Switchable): Promise<boolean>;
  /** Told the connections the book holds each time they are read or written anew: the layer keeps a provider for each (provider.ts). */
  changed?(connections: readonly Connection[]): void;
}

/** What a call on a connection may send of its secrets: its key and headers' values; or, where they wait to be switched on at its place, the words that say so. */
export type Signing = { key: string | undefined; headers: Record<string, string> | undefined } | { waits: string };

/** Where the secrets' key and values for a connection wait (book.ts's head): given for another place than it goes to, or (`was` null) kept with no place. */
interface Held {
  was: string | null;
  place: string;
}

function isLevel(value: unknown): value is Effort {
  return typeof value === "string" && (LEVELS as readonly string[]).includes(value);
}

/** Headers as a connection gave them the old way, each name with its value or none. */
function isHeaderRecord(value: unknown): value is Record<string, string | null> {
  return isRecord(value) && Object.values(value).every((v) => typeof v === "string" || v === null);
}

/** Headers as the connections document keeps them: their names. */
function isHeaderNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

/** A price per million tokens: a number, none at least. */
function isPrice(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** A model's price as kept (`ModelLimitsEntry.cost`); null when it isn't that. */
function priceOf(value: unknown): ModelLimitsEntry["cost"] | null {
  if (!isRecord(value)) return null;
  const { input, output, cacheRead, cacheWrite } = value;
  if (!isPrice(input) || !isPrice(output) || (cacheRead !== undefined && !isPrice(cacheRead)) || (cacheWrite !== undefined && !isPrice(cacheWrite))) return null;
  return { input, output, ...(cacheRead !== undefined ? { cacheRead } : {}), ...(cacheWrite !== undefined ? { cacheWrite } : {}) };
}

/** Limits by model id, as kept: each a window and a longest reply in tokens, whether it takes pictures, audio and video, and its price, any of them there; null when it isn't that. */
function limitRecord(value: unknown): Record<string, ModelLimitsEntry> | null {
  if (!isRecord(value)) return null;
  const out: Record<string, ModelLimitsEntry> = {};
  for (const [model, entry] of Object.entries(value)) {
    if (!isRecord(entry)) return null;
    const { contextWindow, maxTokens, pictures, audio, video } = entry;
    if ((contextWindow !== undefined && !isTokenCount(contextWindow)) || (maxTokens !== undefined && !isTokenCount(maxTokens))) return null;
    if ((pictures !== undefined && typeof pictures !== "boolean") || (audio !== undefined && typeof audio !== "boolean") || (video !== undefined && typeof video !== "boolean")) return null;
    const cost = entry.cost === undefined ? undefined : priceOf(entry.cost);
    if (cost === null) return null;
    const kept: ModelLimitsEntry = {
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(pictures !== undefined ? { pictures } : {}),
      ...(audio !== undefined ? { audio } : {}),
      ...(video !== undefined ? { video } : {}),
      ...(cost !== undefined ? { cost } : {}),
    };
    if (Object.keys(kept).length > 0) out[model] = kept;
  }
  return out;
}

/** A count of retries: a whole number, none at least. */
function isRetries(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** A connection read from its document's entry, each header with the value the entry itself gives (saved the old way), else none; null when it isn't one this build can read. */
function storedOf(raw: unknown): Connection | null {
  if (!isRecord(raw)) return null;
  const { id, name, provider, auth, baseUrl, api, settings, model, effort, headers, serialTools, messageThreads, retries, limits, reported } = raw;
  if (typeof id !== "string" || typeof name !== "string" || typeof provider !== "string" || (auth !== "key" && auth !== "signin" && auth !== "none")) return null;
  if ((baseUrl !== undefined && typeof baseUrl !== "string") || (api !== undefined && typeof api !== "string") || (settings !== undefined && !isSettings(settings)) || (model !== undefined && typeof model !== "string") || (effort !== undefined && !isLevel(effort))) return null;
  if ((serialTools !== undefined && serialTools !== true) || (messageThreads !== undefined && messageThreads !== true) || (retries !== undefined && !isRetries(retries))) return null;
  let named: Record<string, string | null> | undefined;
  if (isHeaderNames(headers)) named = Object.fromEntries(headers.map((header): [string, null] => [header, null]));
  else if (isHeaderRecord(headers)) named = headers;
  else if (headers !== undefined) return null;
  const entered = limits === undefined ? undefined : limitRecord(limits);
  const told = reported === undefined ? undefined : limitRecord(reported);
  if (entered === null || told === null) return null;
  return {
    id,
    name,
    provider,
    auth,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(api !== undefined ? { api } : {}),
    ...(settings !== undefined ? { settings } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(named !== undefined ? { headers: named } : {}),
    ...(serialTools === true ? { serialTools } : {}),
    ...(messageThreads === true ? { messageThreads } : {}),
    ...(retries !== undefined ? { retries } : {}),
    ...(entered !== undefined ? { limits: entered } : {}),
    ...(told !== undefined ? { reported: told } : {}),
  };
}

/** What a connection gives beside its key: names with text values. */
function isSettings(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((v) => typeof v === "string");
}

/**
 * The place a connection's key and headers' values are given for (`placeOf`): its provider and its
 * address, or, where its provider's address holds values of its settings (Cloudflare's account and
 * gateway) and the connection gives none of its own, that address with them filled; and, after them,
 * every other setting its key setup asks that it gives (`askedBeside`), since each is handed on with
 * the key and may change where or how it goes. Where the connection gives its own address, every
 * setting asked that it gives is among them. The one place of a connection: what a host shows a
 * person to switch on is this.
 */
export function placeOfConnection(c: { provider: string; baseUrl?: string | undefined; settings?: Readonly<Record<string, string>> | undefined }): string {
  const filled = c.baseUrl === undefined ? settingsAddress(c.provider, c.settings) : undefined;
  return placeOf(c.provider, c.baseUrl ?? filled, askedBeside(c.provider, c.settings, filled !== undefined), c.settings);
}

function tokenOf(value: unknown): SignInToken | null {
  if (!isRecord(value) || value.type !== "oauth" || typeof value.access !== "string" || typeof value.refresh !== "string" || typeof value.expires !== "number") return null;
  // A token's other fields (an account's id, a scope) are pi-ai's: they are kept as JSON, as the document holds them.
  return JSON.parse(JSON.stringify(value)) as SignInToken;
}

/** A header's name as HTTP allows one: a token of the characters a field name may hold. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * The address a connection gives, checked: an http or https URL with no name or password in it (a
 * credential belongs in the key or a header, where words never show it), and no query or fragment
 * (the paths a call adds would land in them), with the slashes it ends in taken off. Its words never
 * repeat what was typed: it may hold a password.
 */
export function addressOf(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("That isn't an address: give one such as https://example.com/v1.");
  }
  if (url.username !== "" || url.password !== "") throw new Error("An address can't hold a name or a password: give the key in its own field, or a header.");
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`An address starts with http:// or https://, not ${url.protocol}//.`);
  if (url.search !== "" || url.hash !== "" || url.href.includes("?")) throw new Error(`Give the address without what follows "?" or "#": ${url.origin}${url.pathname}`);
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

/** A connection to save, checked against what its provider takes, its headers aside (`headersOf`); throws the words a page shows. */
function checked(input: ConnectionInput, id: string): Connection {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name === "") throw new Error("Give the connection a name.");
  const kind: ProviderKind | undefined = typeof input.provider === "string" ? kindOf(input.provider) : undefined;
  if (kind === undefined) throw new Error(`"${String(input.provider)}" isn't a provider that is offered.`);
  if (!kind.auth.includes(input.auth)) throw new Error(`${kind.name} connections can't use ${input.auth === "signin" ? "a sign-in" : input.auth === "none" ? "no key" : "a key"}.`);
  const baseUrl = typeof input.baseUrl === "string" && input.baseUrl.trim() !== "" ? addressOf(input.baseUrl) : undefined;
  // A sign-in's token is good at its provider alone, so its calls go nowhere else.
  if (baseUrl !== undefined && input.auth === "signin") throw new Error(`A connection that signs in to ${kind.name} goes to ${kind.name}'s own address: leave the address out.`);
  if (baseUrl !== undefined && !kind.takesAddress) throw new Error(`${kind.name} connections go to ${kind.name}'s own addresses. Leave the address out.`);
  if (kind.needsBaseUrl && baseUrl === undefined) throw new Error(kind.compatible !== undefined ? `An ${kind.name} connection needs the server's address.` : `Give the address your ${kind.name} requests go to: ${kind.name} has no address of its own.`);
  const api = typeof input.api === "string" && input.api !== "" ? input.api : undefined;
  if (api !== undefined && !kind.apis.includes(api)) throw new Error(`${kind.name} connections speak ${kind.apis.join(" or ")}, not ${api}.`);
  const model = typeof input.model === "string" && input.model.trim() !== "" ? input.model.trim() : undefined;
  const effort = input.effort ?? undefined;
  if (effort !== undefined && !isLevel(effort)) throw new Error(`"${String(effort)}" isn't an effort: use one of ${LEVELS.join(", ")}.`);
  const limits = input.limits === undefined || input.limits === null ? undefined : limitRecord(input.limits);
  if (limits === null) throw new Error("A model's window and longest reply are whole numbers of tokens above 0.");
  const retries = input.retries ?? undefined;
  if (retries !== undefined && !isRetries(retries)) throw new Error("Retries are a whole number: 0 for none.");
  // What its provider asks beside the key, each with a value; whether it is what the provider asks is held at a save (`settingsRefused`).
  const settings = isSettings(input.settings) ? Object.fromEntries(Object.entries(input.settings).flatMap(([name, value]) => (value.trim() === "" ? [] : [[name, value.trim()]]))) : {};
  return {
    id,
    name,
    provider: kind.id,
    auth: input.auth,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(api !== undefined && kind.apis.length > 1 ? { api } : {}),
    ...(Object.keys(settings).length > 0 ? { settings } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(input.serialTools === true ? { serialTools: true as const } : {}),
    ...(input.messageThreads === true ? { messageThreads: true as const } : {}),
    ...(retries !== undefined ? { retries } : {}),
    ...(limits !== undefined && Object.keys(limits).length > 0 ? { limits } : {}),
  };
}

/**
 * What a save refuses of a connection beyond `checked`, in the words a page shows, where it needs
 * its provider's own key setup read (kinds.ts): a value its provider asks beside the key and it
 * lacks, one its provider takes none of, and one tool call per answer on an API with no switch for
 * it. A document read is not held to these, so that a connection saved before is read as it was.
 */
async function refusedAtSave(connection: Connection): Promise<string | undefined> {
  const kind = kindOf(connection.provider);
  if (kind === undefined) return undefined;
  const way = connection.auth === "key" ? await keyWayOf(kind) : undefined;
  const given = connection.settings ?? {};
  for (const setting of way?.settings ?? []) if (!Object.hasOwn(given, setting.name)) return `Give the ${settingWordsOf(setting.name).label}: ${kind.name} connections need it.`;
  for (const name of Object.keys(given)) if (!(way?.settings ?? []).some((s) => s.name === name)) return `${kind.name} connections take no "${name}".`;
  if (connection.serialTools === true && !holdsSerial(kind, connection.api, connection.model)) return `${kind.name} has no switch for one tool call per answer: leave it off for this connection.`;
  return undefined;
}

/**
 * The headers a saved connection keeps: with `given` absent, the ones it had; null, none; a record,
 * exactly those, a text setting a value and null keeping the one it had under that name. A value
 * stays only with the server it was given for: unless `carried` (the same provider at the same
 * origin), a value this save doesn't give is dropped and its name kept, so it is sent no more until
 * it is given again.
 */
function headersOf(given: ConnectionInput["headers"], had: Connection["headers"], carried: boolean): Connection["headers"] {
  if (given === null) return undefined;
  const asked: unknown = given ?? had ?? {};
  if (!isHeaderRecord(asked)) throw new Error("A connection's headers are names with text values.");
  const headers: Record<string, string | null> = {};
  for (const [name, value] of Object.entries(asked)) {
    // Not repeated: a name typed wrong is often a whole header pasted in, its credential with it.
    if (!HEADER_NAME.test(name)) throw new Error("A header's name is a single word, such as x-team, with no space or colon in it: give its value in its own field.");
    if (given === undefined || value === null) {
      headers[name] = carried ? (own(had, name) ?? null) : null;
      continue;
    }
    if (/[\r\n\0]/.test(value)) throw new Error(`The header "${name}" can't hold a line break.`);
    headers[name] = value;
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

/** Whether two records of places name the same place for the same connections. */
function samePlaces(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const ids = Object.keys(a);
  return ids.length === Object.keys(b).length && ids.every((id) => Object.hasOwn(b, id) && b[id] === a[id]);
}

/** Each header's value: the one the document gives (saved the old way), else the one kept with the secrets, else none. */
function valuesOf(given: Readonly<Record<string, string | null>>, kept: Readonly<Record<string, string>> | undefined): Record<string, string | null> {
  return Object.fromEntries(Object.entries(given).map(([name, value]) => [name, value ?? own(kept, name) ?? null]));
}

/** A connection with each header's value (`valuesOf`). */
function withValues(connection: Connection, kept: Readonly<Record<string, string>> | undefined): Connection {
  return connection.headers === undefined ? connection : { ...connection, headers: valuesOf(connection.headers, kept) };
}

/** A connection that holds no secret: its headers named, none with a value. What a provider is set for (provider.ts) is of this type alone. */
export type BareConnection = Omit<Connection, "headers"> & { headers?: Record<string, null> };

/** A connection without its headers' values (their names kept): what is held of it where no secret may be, as its provider is (provider.ts). */
export function withoutValues(connection: Connection): BareConnection {
  const { headers, ...rest } = connection;
  return headers === undefined ? rest : { ...rest, headers: Object.fromEntries(Object.keys(headers).map((name): [string, null] => [name, null])) };
}

/** The prefix of the id of a connection's provider among the user's pi-ai models. */
const CONNECTION_PROVIDER = "connection:";

/** The id of a connection's provider among the user's pi-ai models (provider.ts). */
export function providerIdOf(connectionId: string): string {
  return `${CONNECTION_PROVIDER}${connectionId}`;
}

/** The place of an entry of the connections document as it came, read well or not; undefined for one that names no provider or address as a connection does. */
function givenPlaceOf(entry: Record<string, unknown>): string | undefined {
  const { provider, baseUrl, settings } = entry;
  if (typeof provider !== "string" || (baseUrl !== undefined && typeof baseUrl !== "string")) return undefined;
  return placeOfConnection({ provider, baseUrl, ...(isSettings(settings) ? { settings } : {}) });
}

/** The headers a call on a connection sends: those that have a value. Only `Book.signing` reads them, so that nothing of them goes where they wait. */
function sentHeaders(connection: Connection): Record<string, string> | undefined {
  const sent = Object.entries(connection.headers ?? {}).filter((entry): entry is [string, string] => entry[1] !== null);
  return sent.length > 0 ? Object.fromEntries(sent) : undefined;
}

/** Reads the connections document as the host gave it (see `Read`); throws the words for one this build can't read. */
function readConnections(raw: unknown): Read {
  if (raw !== null && raw !== undefined && !(isRecord(raw) && raw.v === FORMAT && Array.isArray(raw.connections))) throw new Error(NOT_A_LIST);
  const entries: unknown[] = isRecord(raw) && Array.isArray(raw.connections) ? raw.connections : [];
  const chosen = isRecord(raw) && typeof raw.default === "string" ? raw.default : null;
  const connections: Connection[] = [];
  const notes: string[] = [];
  for (const entry of entries) {
    const stored = storedOf(entry);
    if (stored === null) {
      notes.push("left out a saved connection this build can't read");
      continue;
    }
    // Held to what a save takes, so that a hand edit can't send a call where no save could: a sign-in's token to another address, or a compatible server's key to its SDK's own host.
    try {
      const headers = headersOf(stored.headers, stored.headers, true);
      connections.push({ ...checked(stored, stored.id), ...(headers !== undefined ? { headers } : {}), ...(stored.reported !== undefined ? { reported: stored.reported } : {}) });
    } catch (error) {
      notes.push(`left out the saved connection "${stored.name}": ${errorWords(error)}`);
    }
  }
  return { given: { entries, default: chosen }, connections, notes };
}

/** The connections and their secrets (see the head of this file). */
export class Book {
  /** The connections document as last read well, and its connections as the book uses them; undefined until a read goes well. */
  private given: Given | undefined;
  private kept: Kept | undefined;
  /** Why the connections document as last read can't be used, in words; undefined when it can. */
  private trouble: string | undefined;
  /** The secrets, read once; undefined when they couldn't be, `secretsTrouble` saying why. */
  private secrets: Secrets | undefined;
  private secretsTrouble = "The saved keys and sign-ins couldn't be read: fix what keeps them, then start again.";
  /** Where each connection went as last read or saved (`placeOf`), by its id: what a server reported is let go once its connection goes elsewhere. */
  private readonly places = new Map<string, string>();
  /** The latest read's words, each already in the log. */
  private said = new Set<string>();
  /** Every read and write, one after another. */
  private tail: Promise<unknown> = Promise.resolve();
  /** The documents' first read. */
  private readonly opened: Promise<void>;
  /** Each provider's sign-in changes, one after another. */
  private readonly signinChanges = new Map<string, Promise<unknown>>();
  /** How many of the host's reads failed outright, the first two among them. */
  private failedReads = 0;
  /** Whether the host answered for the user at the documents' first read: false where it failed both reads, as a host does for a user it does not serve. */
  readonly answered: Promise<boolean>;

  constructor(private readonly deps: BookDeps) {
    this.opened = this.serial(async () => {
      // A connection's place counts the settings its key setup asks (`placeOfConnection`): each kind's is read before any place is.
      await readEveryKeyWay().catch(() => undefined);
      await this.readSecrets();
      await this.readAgain().catch(() => undefined);
    });
    this.answered = this.opened.then(() => this.failedReads < 2);
  }

  /** Runs `step` once every step before it has ended, however it ended. */
  private serial<T>(step: () => Promise<T>): Promise<T> {
    const run = this.tail.then(step, step);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** Waits for every read and write queued so far. */
  async settled(): Promise<void> {
    await this.tail;
  }

  /** Reads the secrets, once: no one but the book writes them. */
  private async readSecrets(): Promise<void> {
    let raw: unknown;
    try {
      raw = await this.deps.store.loadSecrets(this.deps.scope);
    } catch {
      this.failedReads += 1;
      return;
    }
    if (raw !== null && raw !== undefined && !(isRecord(raw) && raw.v === FORMAT && isRecord(raw.keys) && isRecord(raw.signins) && (raw.headers === undefined || isRecord(raw.headers)) && (raw.places === undefined || isRecord(raw.places)) && (raw.tools === undefined || isRecord(raw.tools)) && (raw.servers === undefined || isRecord(raw.servers)))) {
      this.secretsTrouble = "The saved keys and sign-ins aren't in a form this build reads: fix or remove them, then start again.";
      return;
    }
    const secrets: Secrets = { keys: {}, headers: {}, places: {}, signins: {}, tools: {}, servers: {} };
    if (isRecord(raw)) {
      if (isRecord(raw.keys)) for (const [id, key] of Object.entries(raw.keys)) if (typeof key === "string") secrets.keys[id] = key;
      if (isRecord(raw.headers)) {
        for (const [id, values] of Object.entries(raw.headers)) {
          if (!isRecord(values)) continue;
          const kept = Object.entries(values).filter((entry): entry is [string, string] => typeof entry[1] === "string");
          if (kept.length > 0) secrets.headers[id] = Object.fromEntries(kept);
        }
      }
      if (isRecord(raw.places)) for (const [id, place] of Object.entries(raw.places)) if (typeof place === "string") secrets.places[id] = place;
      if (isRecord(raw.tools)) for (const [name, value] of Object.entries(raw.tools)) if (typeof value === "string") secrets.tools[name] = value;
      if (isRecord(raw.servers)) for (const [key, state] of Object.entries(raw.servers)) if (isRecord(state)) secrets.servers[key] = state as JsonObject;
      if (isRecord(raw.signins)) {
        for (const [provider, credential] of Object.entries(raw.signins)) {
          const token = tokenOf(credential);
          if (token !== null) secrets.signins[provider] = token;
        }
      }
      if (typeof raw.device === "string") secrets.device = raw.device;
    }
    this.secrets = secrets;
  }

  /**
   * Reads the connections document again, in a step of the queue: the book then holds it as the host
   * gives it now. What a connection's old server reported is let go once it goes elsewhere, and that
   * is written at once; its key and headers' values stay where they are kept, and a connection whose
   * place isn't theirs is said to wait. Resolves with what the read had to say; rejects in words, the
   * connections last read well kept, when the document can't be read, or when what was let go can't
   * be written.
   */
  private async reread(): Promise<string[]> {
    let raw: unknown;
    try {
      raw = await this.deps.store.loadConnections(this.deps.scope);
    } catch {
      this.failedReads += 1;
      this.trouble = NOT_READ;
      throw new Error(NOT_READ);
    }
    let read: Read;
    try {
      read = readConnections(raw);
    } catch (error) {
      this.trouble = errorWords(error);
      throw error;
    }
    this.trouble = undefined;
    const secrets = this.secrets;
    const notes = [...read.notes];
    const moved: Connection[] = [];
    const connections = read.connections.map((c): Connection => {
      const place = placeOfConnection(c);
      // Where it went as last read; at the first read, where its secrets were given for, so that a move made while the host was stopped is told too.
      const was = this.places.get(c.id) ?? (this.kept === undefined ? own(secrets?.places, c.id) : undefined);
      const held = this.heldFor(c);
      if (held !== undefined) notes.push(heldNote(c.name, this.heldWhat(c.id), held));
      const valued = withValues(c, own(secrets?.headers, c.id));
      if (was === undefined || was === place || c.reported === undefined) {
        this.places.set(c.id, place);
        return valued;
      }
      const { reported: _old, ...rest } = valued;
      moved.push(rest);
      return rest;
    });
    this.given = read.given;
    this.hold({ connections, default: read.given.default });
    if (moved.length > 0) {
      await this.writeConnections(moved, [], read.given.default);
      // Its place is learned once this is written, so that a write that fails is made again at the next read.
      for (const c of moved) this.places.set(c.id, placeOfConnection(c));
    }
    return notes;
  }

  /** Where what is kept for `c` waits (see `Held`); undefined where nothing of it does: none is kept, or it was given for the place `c` goes to. */
  private heldFor(c: Connection): Held | undefined {
    const secrets = this.secrets;
    if (secrets === undefined || !(Object.hasOwn(secrets.keys, c.id) || Object.hasOwn(secrets.headers, c.id))) return undefined;
    const place = placeOfConnection(c);
    const was = own(secrets.places, c.id) ?? null;
    return was === place ? undefined : { was, place };
  }

  /** What is kept for a connection, in words (`HeldWhat`). */
  private heldWhat(id: string): HeldWhat {
    const keyed = this.secrets !== undefined && Object.hasOwn(this.secrets.keys, id);
    const valued = this.secrets !== undefined && Object.hasOwn(this.secrets.headers, id);
    if (keyed && !valued) return { noun: "key", be: "was", it: "it" };
    return { noun: keyed ? "key and headers' values" : "headers' values", be: "were", it: "them" };
  }

  /** Logs each of the latest read's words that the read before it didn't have. */
  private say(words: readonly string[]): void {
    for (const line of words) if (!this.said.has(line)) this.deps.log(line);
    this.said = new Set(words);
  }

  /** Reads the connections again and says what the read had to say, each line once in the log; rejects with the words of a read or a write that failed. */
  private async readAgain(): Promise<string[]> {
    try {
      const notes = await this.reread();
      this.say(notes);
      return notes;
    } catch (error) {
      const words = errorWords(error);
      this.say([this.trouble !== undefined && this.kept !== undefined ? `${words} ${LAST_READ_USED}` : words]);
      throw new Error(words);
    }
  }

  /** A turn starts: the connections are read again, after every read and write before it (see the head of this file). Resolves with what the read had to say, in words; never rejects. */
  refresh(): Promise<readonly string[]> {
    return this.serial(() => this.readAgain().catch(() => [...this.said]));
  }

  /**
   * Writes the connections document as last read, with each of `put` in place of the entry of its id
   * (after the rest, where it has none) and every entry of an id in `gone` taken out, `chosen` the
   * default: each header's name goes to the document and its value to the secrets, entries saved the
   * old way moved with them; everything else goes back as the host gave it. The secrets go first, when
   * anything of them changed (`change.keys`, the keys to keep; `change.places`, the place a
   * connection's key and values are now kept for, null for none), so that no value leaves the
   * document before it is kept; the book then holds what was written.
   */
  private async writeConnections(put: readonly Connection[], gone: readonly string[], chosen: string | null, change: { keys?: Record<string, string>; places?: Record<string, string | null> } = {}): Promise<void> {
    const secrets = this.secrets;
    const values: Record<string, Record<string, string>> = { ...secrets?.headers };
    const places: Record<string, string> = { ...secrets?.places };
    let changed = secrets !== undefined && change.keys !== undefined && JSON.stringify(change.keys) !== JSON.stringify(secrets.keys);
    /** Keeps `headers`' values as connection `id`'s. */
    const keep = (id: string, headers: Connection["headers"]): void => {
      const before = JSON.stringify(own(values, id) ?? null);
      const set = Object.entries(headers ?? {}).filter((entry): entry is [string, string] => entry[1] !== null);
      if (set.length > 0) values[id] = Object.fromEntries(set);
      else delete values[id];
      if (JSON.stringify(own(values, id) ?? null) !== before) changed = true;
    };
    const entries: unknown[] = [];
    for (const entry of this.given?.entries ?? []) {
      const id = isRecord(entry) && typeof entry.id === "string" ? entry.id : undefined;
      if (id !== undefined && gone.includes(id)) {
        keep(id, undefined);
        continue;
      }
      // Saved the old way, its headers' values in it: the values move to the secrets, the names stay, and the place is the document's, where they were written beside it, unless the secrets keep something of the connection's already, whose place stands.
      if (secrets !== undefined && id !== undefined && isRecord(entry) && isHeaderRecord(entry.headers) && !put.some((c) => c.id === id)) {
        const inUse = this.kept?.connections.find((c) => c.id === id);
        const keptBefore = Object.hasOwn(secrets.keys, id) || Object.hasOwn(secrets.headers, id);
        keep(id, inUse !== undefined ? inUse.headers : valuesOf(entry.headers, own(values, id)));
        const place = givenPlaceOf(entry);
        if (place !== undefined && !keptBefore) places[id] = place;
        entries.push({ ...entry, headers: Object.keys(entry.headers) });
        continue;
      }
      entries.push(entry);
    }
    for (const c of put) {
      keep(c.id, c.headers);
      const { headers, ...rest } = c;
      const kept: StoredConnection = { ...rest, ...(headers !== undefined ? { headers: Object.keys(headers) } : {}) };
      const at = entries.findIndex((e) => isRecord(e) && e.id === c.id);
      if (at === -1) entries.push(kept);
      else entries[at] = kept;
    }
    for (const [id, place] of Object.entries(change.places ?? {})) {
      if (place === null) delete places[id];
      else places[id] = place;
    }
    // The secrets are written first and held with the connections, after both are written, with nothing awaited between: a call made while they are written finds the connections and their keys as they stood. Where the connections could not be written, the book goes on holding the keys it had, as it holds the connections it had; the secrets written stay on the disk until the book next writes its own (a read again takes the connections, never the secrets).
    let held: (() => void) | undefined;
    if (secrets !== undefined) {
      const keys = change.keys ?? secrets.keys;
      const at = this.placesFor(keys, values, places);
      if (changed || !samePlaces(at, secrets.places)) held = await this.savedSecrets(keys, values, at);
    }
    // An entry the book can't read goes back exactly as the host gave it, which the host keeps whole whatever it holds: a save changes nothing of the user's but its own change.
    const asGiven = entries as StoredConnection[];
    const doc: ConnectionsDoc = { v: FORMAT, default: chosen, connections: asGiven };
    try {
      await this.deps.store.saveConnections(this.deps.scope, structuredClone(doc));
    } catch {
      throw new Error(NOT_WRITTEN);
    }
    const read = readConnections(doc);
    held?.();
    this.given = read.given;
    this.hold({ connections: read.connections.map((c) => withValues(c, own(this.secrets?.headers, c.id))), default: chosen });
  }

  /** The connections as the book now holds them, its listener told. */
  private hold(kept: Kept): void {
    this.kept = kept;
    this.deps.changed?.(kept.connections);
  }

  /**
   * Writes the secrets as the book holds them, with `keys`, `headers` and `places` in place of its own
   * where given; the book holds those once they are written. A host's document marked not to be
   * written is never written: the book then holds them at once.
   */
  private async writeSecrets(keys?: Record<string, string>, headers?: Record<string, Record<string, string>>, places?: Record<string, string>, tools?: Record<string, string>, servers?: Record<string, JsonObject>): Promise<void> {
    (await this.savedSecrets(keys, headers, places, tools, servers))();
  }

  /** Writes the secrets as `writeSecrets` does, and answers the step that makes the book hold them, for a caller that holds them together with what it writes after. */
  private async savedSecrets(keys?: Record<string, string>, headers?: Record<string, Record<string, string>>, places?: Record<string, string>, tools?: Record<string, string>, servers?: Record<string, JsonObject>): Promise<() => void> {
    const secrets = this.secrets;
    if (secrets === undefined) return () => undefined;
    const next = { keys: keys ?? secrets.keys, headers: headers ?? secrets.headers, tools: tools ?? secrets.tools, servers: servers ?? secrets.servers };
    const at = places ?? this.placesFor(next.keys, next.headers, secrets.places);
    const doc: SecretsDoc = {
      v: FORMAT,
      keys: next.keys,
      signins: secrets.signins,
      ...(secrets.device !== undefined ? { device: secrets.device } : {}),
      ...(Object.keys(next.headers).length > 0 ? { headers: next.headers } : {}),
      ...(Object.keys(at).length > 0 ? { places: at } : {}),
      ...(Object.keys(next.tools).length > 0 ? { tools: next.tools } : {}),
      ...(Object.keys(next.servers).length > 0 ? { servers: next.servers } : {}),
    };
    if (this.deps.store.secretsWritten !== false) {
      try {
        await this.deps.store.saveSecrets(this.deps.scope, structuredClone(doc));
      } catch {
        throw new Error(SECRETS_NOT_WRITTEN);
      }
    }
    return () => {
      secrets.keys = next.keys;
      secrets.headers = next.headers;
      secrets.places = at;
      secrets.tools = next.tools;
      secrets.servers = next.servers;
    };
  }

  /** Of `places`, those of the connections that have a key or headers' values kept: the secrets keep a place beside what was given for it alone. */
  private placesFor(keys: Readonly<Record<string, string>>, headers: Readonly<Record<string, unknown>>, places: Readonly<Record<string, string>>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const id of new Set([...Object.keys(keys), ...Object.keys(headers)])) {
      const place = own(places, id);
      if (place !== undefined) out[id] = place;
    }
    return out;
  }

  /** The connections as last read well; rejects with the words of a document never read well. */
  private async keptNow(): Promise<Kept> {
    await this.opened;
    if (this.kept === undefined) throw new Error(this.trouble ?? NOT_READ);
    return this.kept;
  }

  /** The secrets; rejects with the words of a document that couldn't be read. */
  private async secretsNow(): Promise<Secrets> {
    await this.opened;
    if (this.secrets === undefined) throw new Error(this.secretsTrouble);
    return this.secrets;
  }

  async connections(): Promise<readonly Connection[]> {
    return (await this.keptNow()).connections;
  }

  async defaultId(): Promise<string | null> {
    return (await this.keptNow()).default;
  }

  /** One connection (null: the default); null when there is no such connection. */
  /** Whether the book holds connection `id` now: read with nothing awaited, as a call is about to go on it. */
  holds(id: string): boolean {
    return this.kept?.connections.some((c) => c.id === id) === true;
  }

  async connection(id: string | null): Promise<Connection | null> {
    const kept = await this.keptNow();
    const wanted = id ?? kept.default;
    return wanted === null ? null : (kept.connections.find((c) => c.id === wanted) ?? null);
  }

  /** Finds one connection by id, exact name, or case-insensitive name (`null` or `"default"`: the default); null when none matches. */
  async findConnection(wanted: string | null): Promise<Connection | null> {
    const kept = await this.keptNow();
    if (wanted === null || wanted === "default") {
      return kept.default === null ? null : (kept.connections.find((c) => c.id === kept.default) ?? null);
    }
    const byId = kept.connections.find((c) => c.id === wanted);
    if (byId !== undefined) return byId;
    const byName = kept.connections.find((c) => c.name === wanted);
    if (byName !== undefined) return byName;
    const lower = wanted.toLowerCase();
    return kept.connections.find((c) => c.name.toLowerCase() === lower) ?? null;
  }

  /** The key kept for a connection, waiting or not: whether one is set. What a call sends is `signing`'s. */
  async key(id: string): Promise<string | undefined> {
    return own((await this.secretsNow()).keys, id);
  }

  /**
   * What a call on `c` signs with and sends of its secrets (`Signing`): its key and its headers'
   * values where they were given for the place it goes to now. Where they were given for another, or
   * kept with no place, they wait: the host's switches are asked for the connection at its place,
   * and once it is on they go there, and that place is recorded beside them; until then nothing of
   * them is sent, and the words say so.
   */
  async signing(c: Connection): Promise<Signing> {
    const secrets = await this.secretsNow();
    const held = this.heldFor(c);
    if (held !== undefined) {
      if (!(await this.deps.switchedOn({ kind: "connection", name: c.name, target: held.place }))) return { waits: waitWords(c.name, this.heldWhat(c.id), held) };
      await this.serial(() => this.placeAt(c.id, held.place));
    }
    return { key: own(secrets.keys, c.id), headers: sentHeaders(c) };
  }

  /** Whether what is kept for `c` waits for its switch at the place it goes to (see `signing`), the host's switches asked. */
  async waiting(c: Connection): Promise<boolean> {
    await this.opened;
    const held = this.heldFor(c);
    return held !== undefined && !(await this.deps.switchedOn({ kind: "connection", name: c.name, target: held.place }));
  }

  /** Records that what is kept for connection `id` goes to `place`, its switch on there; a write that fails is said in the log, and the switch is asked again at the next call. */
  private async placeAt(id: string, place: string): Promise<void> {
    const secrets = this.secrets;
    if (secrets === undefined || own(secrets.places, id) === place) return;
    try {
      await this.writeSecrets(undefined, undefined, this.placesFor(secrets.keys, secrets.headers, { ...secrets.places, [id]: place }));
    } catch (error) {
      this.deps.log(errorWords(error));
    }
  }

  /** The names of the secrets set for his tools and servers (C4), sorted. */
  async toolSecretNames(): Promise<string[]> {
    return Object.keys((await this.secretsNow()).tools).sort();
  }

  /** The value of a secret his tools and servers send, by its name; undefined when none is set. */
  async toolSecret(name: string): Promise<string | undefined> {
    return own((await this.secretsNow()).tools, name);
  }

  /** What pi-mcp keeps of one of his servers' sign-ins, by `mcp__<server>|<address>`; undefined when nothing is kept. */
  async serverSignIn(key: string): Promise<JsonObject | undefined> {
    const kept = own((await this.secretsNow()).servers, key);
    return kept === undefined ? undefined : structuredClone(kept);
  }

  /** Keeps what pi-mcp keeps of one of his servers' sign-ins, or (null) lets it go, written at once. */
  setServerSignIn(key: string, state: JsonObject | null): Promise<void> {
    return this.serial(async () => {
      const servers = { ...(await this.secretsNow()).servers };
      if (state === null) delete servers[key];
      else servers[key] = structuredClone(state);
      await this.writeSecrets(undefined, undefined, undefined, undefined, servers);
    });
  }

  /**
   * Sets the secret of a name for his tools and servers, or (null) takes it away, written at once. A
   * value is `floor` characters at least (`calls.minSecretChars`), as a key is: it is taken out of what
   * an address answers by that floor.
   */
  setToolSecret(name: string, value: string | null, floor: number): Promise<void> {
    return this.serial(async () => {
      const secrets = await this.secretsNow();
      if (name.trim() === "") throw new Error("A secret needs a name: the name a tool's or a server's file gives it.");
      if (value !== null && value.trim().length < floor) throw new Error(`A secret needs ${floor} characters at least: it is taken out of whatever an address says back, and a shorter one only where it stands as a word of its own. ${settingWords(MODELS.secretFloor)} says how many.`);
      const tools = { ...secrets.tools };
      if (value === null) delete tools[name];
      else tools[name] = value;
      await this.writeSecrets(undefined, undefined, undefined, tools);
    });
  }

  /**
   * Adds a connection or changes one, and its key: a key given is kept, null takes it away, absent
   * leaves it as it was. A connection that no longer signs with a key keeps none. A new connection's
   * id is `id` where it is given (one copied from elsewhere keeps its own), refused where a saved
   * connection has it already, else one made. What was stored for one server goes to no other (see
   * the head of this file): a save that leaves a connection elsewhere than its key and headers'
   * values were given for, and gives none of them, keeps them where they were given, to wait for the
   * switch; one that gives a key or a header's value gives it for the new place, and lets go of what
   * it doesn't give again; what the old server reported goes. A new connection starts with only what
   * it is given. A key is `floor` characters at least (`calls.minSecretChars`). The first connection is
   * the default. The document is read again first, and written as it was read with this change.
   */
  async save(input: ConnectionInput, key: string | null | undefined, id: string | (() => string), floor: number): Promise<Connection> {
    return this.serial(async () => {
      const secrets = await this.secretsNow();
      await this.readAgain();
      const kept = await this.keptNow();
      const at = input.id === undefined ? -1 : kept.connections.findIndex((c) => c.id === input.id);
      if (input.id !== undefined && at === -1) throw new Error("That connection is no longer there: reload the page.");
      if (typeof id === "string") {
        if (input.id !== undefined) throw new Error("A save makes a connection under a given id, or changes the connection of its own id, not both.");
        if (id.trim() === "") throw new Error("A connection's id can't be empty.");
        const holder = this.given?.entries.find((e) => isRecord(e) && e.id === id);
        if (holder !== undefined) throw new Error(`The id "${id}" is the saved connection ${isRecord(holder) && typeof holder.name === "string" ? `"${holder.name}"` : "this build can't read"}'s already: a connection is made under an id no other has.`);
      }
      const connection = checked(input, input.id ?? (typeof id === "string" ? id : id()));
      const refused = await refusedAtSave(connection);
      if (refused !== undefined) throw new Error(refused);
      if (key !== undefined && key !== null && (typeof key !== "string" || key.trim() === "")) throw new Error("A key can't be empty: leave it out to keep the one there is.");
      if (typeof key === "string" && key.trim().length < floor) throw new Error(`A key needs ${floor} characters at least: a key is taken out of whatever a server says back (some repeat a key they refuse), and a shorter one only where it stands as a word of its own. ${settingWords(MODELS.secretFloor)} says how many. For a server that takes any key, choose No key: its calls then send "none".`);
      const before = at === -1 ? undefined : kept.connections[at];
      const place = placeOfConnection(connection);
      // Its key and values were given for another place than this save leaves it at, or for none.
      const elsewhere = before !== undefined && this.heldFor(connection) !== undefined;
      const giving = typeof key === "string" || Object.values(input.headers ?? {}).some((value) => typeof value === "string");
      const carried = before !== undefined && !(elsewhere && giving);
      const headers = headersOf(input.headers, before?.headers, carried);
      const samePlace = before !== undefined && placeOfConnection(before) === place;
      const saved: Connection = { ...connection, ...(headers !== undefined ? { headers } : {}), ...(samePlace && before?.reported !== undefined ? { reported: before.reported } : {}) };
      const keys = { ...secrets.keys };
      if (saved.auth !== "key" || key === null || (key === undefined && !carried)) delete keys[saved.id];
      else if (typeof key === "string") keys[saved.id] = key.trim();
      // What waits keeps the place it was given for; what this save gives, or keeps where it was given, is for the place the connection goes to.
      const places = { [saved.id]: elsewhere && !giving ? (own(secrets.places, saved.id) ?? null) : place };
      await this.writeConnections([saved], [], kept.default ?? saved.id, { keys, places });
      this.places.set(saved.id, place);
      return saved;
    });
  }

  /** Takes a connection away, with its key and its headers' values; when it was the default there is none until the user picks one. */
  async remove(id: string): Promise<void> {
    await this.serial(async () => {
      const secrets = await this.secretsNow();
      await this.readAgain();
      const kept = await this.keptNow();
      const keys = { ...secrets.keys };
      delete keys[id];
      await this.writeConnections([], [id], kept.default === id ? null : kept.default, { keys });
      this.places.delete(id);
    });
  }

  async setDefault(id: string | null): Promise<void> {
    await this.serial(async () => {
      await this.readAgain();
      const kept = await this.keptNow();
      if (id !== null && !kept.connections.some((c) => c.id === id)) throw new Error("That connection is no longer there: reload the page.");
      await this.writeConnections([], [], id);
    });
  }

  /** Keeps what a connection's server reported of its models' limits, by model id, when it listed them: kept while the connection still goes to that server. */
  async noteReported(listed: Connection, reported: Record<string, ModelLimitsEntry>): Promise<void> {
    await this.serial(async () => {
      // A document that can't be read is said by the read: the report waits for the next list.
      if (!(await this.readAgain().then(() => true, () => false))) return;
      const kept = await this.keptNow();
      const was = kept.connections.find((c) => c.id === listed.id);
      if (was === undefined || placeOfConnection(was) !== placeOfConnection(listed) || JSON.stringify(was.reported ?? {}) === JSON.stringify(reported)) return;
      const { reported: _old, ...rest } = was;
      await this.writeConnections([Object.keys(reported).length > 0 ? { ...rest, reported } : rest], [], kept.default);
    });
  }

  /** This installation's id, made the first time it is asked for and kept. */
  async device(make: () => string): Promise<string> {
    return this.serial(async () => {
      const secrets = await this.secretsNow();
      const device = secrets.device ?? make();
      if (secrets.device === undefined) {
        secrets.device = device;
        await this.writeSecrets();
      }
      return device;
    });
  }

  async signin(provider: string): Promise<SignInToken | undefined> {
    return own((await this.secretsNow()).signins, provider);
  }

  /** Every secret the book holds, for words that must never show one: keys, headers' values, which may carry a gateway's or a proxy's credential, and sign-ins' tokens. */
  async secretValues(): Promise<string[]> {
    await this.opened;
    const inUse = (this.kept?.connections ?? []).flatMap((c) => Object.values(c.headers ?? {}).filter((v): v is string => v !== null));
    const secrets = this.secrets;
    if (secrets === undefined) return inUse;
    return [...Object.values(secrets.keys), ...Object.values(secrets.headers).flatMap((values) => Object.values(values)), ...Object.values(secrets.signins).flatMap((c) => [c.access, c.refresh]), ...Object.values(secrets.servers).flatMap(serverSecrets), ...inUse];
  }

  /**
   * Runs one change of a provider's sign-in after the ones before it. A wait the signal ends never
   * starts its change; a change that started finishes, since a refresh may already have rotated the
   * token it is saving.
   */
  private signinChange<T>(provider: string, change: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    const start = (): Promise<T> => {
      signal?.throwIfAborted();
      return change();
    };
    const run = (this.signinChanges.get(provider) ?? Promise.resolve()).then(start, start);
    const settled = run.catch(() => undefined);
    this.signinChanges.set(provider, settled);
    void settled.then(() => {
      if (this.signinChanges.get(provider) === settled) this.signinChanges.delete(provider);
    });
    if (signal === undefined) return run;
    // Only the wait gives way to the signal: once the change runs, its result stands.
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    const stop = (): void => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    void run.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
    return promise;
  }

  /** pi-ai's view of the sign-ins: read, list, change one at a time per provider, and forget. */
  readonly credentials: CredentialStore = {
    // A connection's provider keeps nothing here: its key is read by its own auth (provider.ts), where a document that can't be read is said in the book's words. Nothing is read for it.
    read: async (providerId) => (providerId.startsWith(CONNECTION_PROVIDER) ? undefined : this.signin(providerId)),
    list: async () => Object.keys((await this.secretsNow()).signins).map((providerId) => ({ providerId, type: "oauth" as const })),
    modify: (providerId, fn, options) =>
      this.signinChange(
        providerId,
        async (): Promise<Credential | undefined> => {
          const secrets = await this.secretsNow();
          const current: OAuthCredential | undefined = own(secrets.signins, providerId);
          const next = await fn(current);
          if (next === undefined) return current;
          // The book keeps sign-ins alone: a key is a connection's, never a provider's.
          const token = next.type === "oauth" ? tokenOf(next) : null;
          if (token === null) throw new Error("Keys are kept with their connections, not by provider.");
          secrets.signins[providerId] = token;
          await this.serial(() => this.writeSecrets());
          return token;
        },
        options?.signal,
      ),
    delete: (providerId, options) =>
      this.signinChange(
        providerId,
        async () => {
          const secrets = await this.secretsNow();
          if (!Object.hasOwn(secrets.signins, providerId)) return;
          delete secrets.signins[providerId];
          await this.serial(() => this.writeSecrets());
        },
        options?.signal,
      ),
  };
}

/** The values a server's kept sign-in holds that must never show: its tokens and its client's secret. */
export function serverSecrets(state: JsonObject): string[] {
  const out: string[] = [];
  const tokens = state["tokens"];
  if (isRecord(tokens)) for (const name of ["access_token", "refresh_token", "id_token"]) if (typeof tokens[name] === "string") out.push(tokens[name]);
  const client = state["clientInformation"];
  if (isRecord(client) && typeof client["client_secret"] === "string") out.push(client["client_secret"]);
  return out;
}
