// Signing in to his MCP servers reached at an address that ask for it (release 3.2.2's design of the
// outside tools, 4.91 (d)): the owner's own press, started and finished by the host, the tokens kept in
// the secrets document (`SecretsDoc.servers`), never in the tree, a trace, a log or a page. A server asks
// for a sign-in when his file gives it no `Authorization` header of its own.
//
// Nothing of a sign-in goes to an origin the owner has not switched on: the server's own origin is
// allowed by the server's own switch; every other origin it calls (where its metadata, its client's
// registration, its tokens and their renewal are) is a thing of its own, kind `mcp-sign-in`, the server's
// name and the origin, asked of the host's switches before anything is sent there. One that is not on is
// listed waiting, the sign-in waits for it, and starting the sign-in again goes on once it is on. No
// request of a sign-in follows a redirect. The loopback listener is opened only where the host asks.
//
// On Pi: pi-mcp's sign-in in two halves (`startMcpSignIn`, `completeMcpSignIn`), its loopback listener
// and pasted address (`listenForLoopbackSignIn`, `waitForLoopbackSignIn`, `responseFromRedirectUrl`), and
// the auth provider that sends and renews the token on the server's own transport
// (`createMcpAuthProvider`), with the store an application supplies (`McpOAuthServerStore`: here the
// secrets document, its refresh lock a chain in this process, the one that keeps that document). Every
// request of a sign-in goes through the harness's fetch by the `fetch` option the patch of pi-mcp this
// repository carries adds; without it pi-mcp sends a sign-in's requests through the global fetch.

import type { AuthProvider } from "@earendil-works/pi-mcp";
import { completeMcpSignIn, createMcpAuthProvider, listenForLoopbackSignIn, type McpOAuthServerStore, type McpOAuthSettings, type McpOAuthState, type McpSignInRedirect, type OAuthCallbackPage, type OAuthCallbackServer, responseFromRedirectUrl, startMcpSignIn, waitForLoopbackSignIn } from "@earendil-works/pi-mcp/oauth";
import { mcpNamespace } from "@earendil-works/pi-mcp";
import type { JsonObject, Log, ServerSignInStart, ServerSignInState, SignInPage, SwitchesPort } from "../../contract";
import type { McpServer } from "../../files/mcp";
import type { ServerSignIns } from "../../model";
import { serverSecrets } from "../../model/book";

/** The name the harness signs in as, where a server registers its client. */
const CLIENT_NAME = "rp-harness";

/** pi-mcp's loopback address for a sign-in answered by a pasted address, with nothing listening on it. */
const PASTED_REDIRECT = "http://127.0.0.1/callback";

/**
 * A request of a sign-in to an origin not switched on: nothing was sent. A `TypeError`, as a fetch that
 * cannot be made is, so that pi-mcp's discovery does not read it as "no metadata there" and go on elsewhere.
 */
export class SignInWaits extends TypeError {
  constructor(readonly origin: string) {
    super(`The sign-in waits for ${origin} to be switched on.`);
  }
}

/** Where a sign-in that is pasted says the browser goes back to: his file's callback, with its port where `callbackPort` gives it, or the plain one. */
function pastedRedirect(settings: McpOAuthSettings): string {
  if (settings.callbackUrl === undefined && settings.callbackPort === undefined) return PASTED_REDIRECT;
  const url = new URL(settings.callbackUrl ?? PASTED_REDIRECT);
  if (url.port !== "" || settings.callbackPort === undefined) return settings.callbackUrl ?? PASTED_REDIRECT;
  url.port = String(settings.callbackPort);
  return url.href;
}

type Reached = McpServer & { runs: Extract<McpServer["runs"], { address: string }> };

/**
 * The fetch of a server's sign-in refused a request to the server's own origin: its switch is not on for
 * exactly its address. A `TypeError`, as `SignInWaits` is, so discovery never falls back past it.
 */
export class ServerNotOn extends TypeError {
  constructor(server: string) {
    super(`The server "${server}" is not switched on: switch it on, then sign in.`);
  }
}

/** A server that may sign in: one reached at an address whose file gives its sign-in (`oauth`), or no `Authorization` header. */
export function signsIn(server: McpServer): server is Reached {
  return "address" in server.runs && (server.runs.oauth !== undefined || !Object.keys(server.runs.headers).some((name) => name.toLowerCase() === "authorization"));
}

/** The key a server's sign-in is kept under, as Pi keys it: its namespace, then its address. */
function keyOf(server: Reached): string {
  return `${mcpNamespace(server.name)}|${server.runs.address}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** An open sign-in. */
interface Flow {
  id: string;
  user: string;
  server: Reached;
  settings: McpOAuthSettings;
  redirectUrl: string;
  authorization: McpSignInRedirect;
  stop: AbortController;
  callback?: OAuthCallbackServer;
}

export interface SignInsDeps {
  switches: SwitchesPort | undefined;
  /** The secrets document's servers' sign-ins, for a user. */
  kept(user: string): ServerSignIns;
  log: Log;
  /** Lets a server's running client go, so that its next start carries what the sign-in kept. */
  letGo(user: string, server: McpServer): Promise<void>;
  /** Whether a server asked for a sign-in when it was last reached. */
  needs(user: string, server: McpServer): boolean;
  /** Takes every secret a server's sign-in holds out of words. */
  clean(text: string, secrets: readonly string[]): string;
  /** A secret's value, for the client secret his file names. */
  secret(user: string, name: string): Promise<string | undefined>;
}

export class SignIns {
  readonly #d: SignInsDeps;
  readonly #flows = new Map<string, Flow>();
  /** Why the last flow of a server ended without signing in, by the user and its key. */
  readonly #ended = new Map<string, string>();
  /** Every origin a server's sign-in was found to call besides its own, by the user and its key. */
  readonly #seen = new Map<string, Set<string>>();
  /** The secrets each kept sign-in holds, as last loaded or saved, by the user and its key: what is taken out of words. */
  readonly #held = new Map<string, string[]>();
  /** The secrets a server's client secret was last given from, by the user and its key. */
  readonly #given = new Map<string, string[]>();
  readonly #locks = new Map<string, Promise<unknown>>();
  /** The origin the fetch of a server's sign-in last refused, by the user and its key, until it is taken. */
  readonly #refused = new Map<string, string>();

  constructor(deps: SignInsDeps) {
    this.#d = deps;
  }

  /** The secrets a server's kept sign-in holds, as last read or written, and its client secret as last given. */
  secretsOf(user: string, server: McpServer): readonly string[] {
    if (!signsIn(server)) return [];
    const at = `${user}\0${keyOf(server)}`;
    return [...(this.#held.get(at) ?? []), ...(this.#given.get(at) ?? [])];
  }

  /** The store pi-mcp keeps a server's sign-in in: the secrets document, its renewals one at a time. */
  #store(user: string, server: Reached): McpOAuthServerStore {
    const key = keyOf(server);
    const at = `${user}\0${key}`;
    const kept = this.#d.kept(user);
    return {
      load: async () => {
        const state = await kept.load(key);
        this.#held.set(at, state === undefined ? [] : serverSecrets(state));
        return state as McpOAuthState | undefined;
      },
      save: async (state) => {
        const plain = JSON.parse(JSON.stringify(state)) as JsonObject;
        this.#held.set(at, serverSecrets(plain));
        await kept.save(key, plain);
      },
      withRefreshLock: (fn) => this.#locked(at, fn),
    };
  }

  /** Runs `fn` after every renewal of the same sign-in begun before it, in this process. */
  async #locked<T>(at: string, fn: () => Promise<T>): Promise<T> {
    const before = this.#locks.get(at) ?? Promise.resolve();
    const { promise: done, resolve } = Promise.withResolvers<void>();
    const mine = before.then(() => done);
    this.#locks.set(at, mine);
    await before.catch(() => undefined);
    try {
      return await fn();
    } finally {
      resolve();
      if (this.#locks.get(at) === mine) this.#locks.delete(at);
    }
  }

  /**
   * The fetch every request of a server's sign-in, and of its transport, goes through: to the server's own
   * origin while its own switch is on for exactly its address, or to an origin whose `mcp-sign-in` switch is
   * on; never a redirect. Anything else is refused, nothing sent; another origin is kept as one the sign-in
   * waits for.
   */
  fetchFor(user: string, server: Reached): typeof fetch {
    const own = new URL(server.runs.address).origin;
    const seen = this.#seenOf(user, server);
    const guarded = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const origin = new URL(input instanceof Request ? input.url : String(input)).origin;
      if (origin === own && !(await this.#serverOn(user, server))) throw new ServerNotOn(server.name);
      if (origin !== own) {
        seen.add(origin);
        const state = this.#d.switches === undefined ? "off" : await this.#d.switches.state(user, { kind: "mcp-sign-in", name: server.name, target: origin });
        if (state !== "on") {
          this.#refused.set(`${user}\0${keyOf(server)}`, origin);
          throw new SignInWaits(origin);
        }
      }
      return fetch(input, { ...init, redirect: "error" });
    };
    return Object.assign(guarded, { preconnect: fetch.preconnect });
  }

  /**
   * The origin the fetch of a server's sign-in refused since this was last asked, taken: what a renewal
   * that pi-mcp ends as "sign in again" waited for, where it refused one.
   */
  takeRefused(user: string, server: McpServer): string | undefined {
    if (!signsIn(server)) return undefined;
    const at = `${user}\0${keyOf(server)}`;
    const origin = this.#refused.get(at);
    this.#refused.delete(at);
    return origin;
  }

  /** Whether the server's own switch is on for exactly its address. */
  async #serverOn(user: string, server: Reached): Promise<boolean> {
    return this.#d.switches !== undefined && (await this.#d.switches.state(user, { kind: "mcp-server", name: server.name, target: server.runs.address })) === "on";
  }

  #seenOf(user: string, server: Reached): Set<string> {
    const at = `${user}\0${keyOf(server)}`;
    let seen = this.#seen.get(at);
    if (seen === undefined) {
      seen = new Set();
      this.#seen.set(at, seen);
    }
    return seen;
  }

  /** Pi's settings of a server's sign-in, as his file's `oauth` gives them, its client secret given its value; one not set is thrown. */
  async #settings(user: string, server: Reached): Promise<McpOAuthSettings> {
    const oauth = server.runs.oauth;
    if (oauth === undefined) return {};
    let clientSecret: string | undefined;
    if (oauth.clientSecret !== undefined) {
      const given: string[] = [];
      clientSecret = "";
      for (const part of oauth.clientSecret) {
        if ("text" in part) clientSecret += part.text;
        else {
          const value = await this.#d.secret(user, part.secret);
          if (value === undefined) throw new Error(`the secret ${part.secret} it is given as oauth.clientSecret is not set`);
          given.push(value);
          clientSecret += value;
        }
      }
      this.#given.set(`${user}\0${keyOf(server)}`, given);
    }
    return {
      ...(oauth.clientId !== undefined ? { clientId: oauth.clientId } : {}),
      ...(clientSecret !== undefined ? { clientSecret } : {}),
      ...(oauth.callbackPort !== undefined ? { callbackPort: oauth.callbackPort } : {}),
      ...(oauth.callbackUrl !== undefined ? { callbackUrl: oauth.callbackUrl } : {}),
      ...(oauth.scope !== undefined ? { scope: oauth.scope } : {}),
      ...(oauth.clientName !== undefined ? { clientName: oauth.clientName } : {}),
      ...(oauth.clientRegistration !== undefined ? { clientRegistration: oauth.clientRegistration } : {}),
      ...(oauth.authServerMetadataUrl !== undefined ? { authServerMetadataUrl: new URL(oauth.authServerMetadataUrl) } : {}),
    };
  }

  /** The auth provider of a server that signs in, for its transport: it sends the kept token and renews it, through the same fetch; it never opens a browser. */
  async providerFor(user: string, server: McpServer): Promise<AuthProvider | undefined> {
    if (!signsIn(server)) return undefined;
    const settings = await this.#settings(user, server);
    return createMcpAuthProvider({ serverUrl: server.runs.address, store: this.#store(user, server), settings: () => settings, clientName: CLIENT_NAME, fetch: this.fetchFor(user, server), onChallenge: () => {} });
  }

  /** Where a server's sign-in stands. */
  async state(user: string, server: McpServer): Promise<ServerSignInState> {
    if (!signsIn(server)) return { needed: false, signedIn: false, until: null, flow: null, ended: null, calls: [] };
    const kept = await this.#store(user, server).load();
    const signedIn = typeof kept?.tokens?.access_token === "string";
    const own = new URL(server.runs.address).origin;
    const origins = new Set(this.#seenOf(user, server));
    const discovery = kept?.discovery;
    for (const url of [discovery?.authorizationServerUrl, discovery?.resourceMetadataUrl, discovery?.authorizationServerMetadata?.token_endpoint, discovery?.authorizationServerMetadata?.registration_endpoint]) {
      if (typeof url === "string" && URL.canParse(url)) origins.add(new URL(url).origin);
    }
    origins.delete(own);
    const calls = await Promise.all([...origins].sort().map(async (origin) => ({ origin, state: this.#d.switches === undefined ? ("off" as const) : await this.#d.switches.state(user, { kind: "mcp-sign-in", name: server.name, target: origin }) })));
    const flow = [...this.#flows.values()].find((one) => one.user === user && one.server.name === server.name);
    return { needed: !signedIn && this.#d.needs(user, server), signedIn, until: signedIn ? (kept?.tokensExpireAt ?? null) : null, flow: flow?.id ?? null, ended: this.#ended.get(`${user}\0${keyOf(server)}`) ?? null, calls };
  }

  /** Starts, or goes on with, a server's sign-in, once its own switch is on (`ExternalApi.signIn`'s `start`). */
  async start(user: string, server: McpServer, options: { redirect?: string } | { listen: true; page: (page: SignInPage) => string } = {}): Promise<ServerSignInStart> {
    // pi-mcp's own page never shows: a listen comes with the host's, from a host that passes the types by too.
    const listen = "listen" in options && options.listen === true;
    if (listen && typeof (options as { page?: unknown }).page !== "function") throw new Error("A sign-in that listens on this machine needs the host's page for the browser.");
    if (server.off === true) throw new Error(`The server "${server.name}" is switched off in its file, so nothing signs in to it.`);
    if (!signsIn(server)) throw new Error(`The server "${server.name}" asks for no sign-in.`);
    if (!(await this.#serverOn(user, server))) throw new Error(new ServerNotOn(server.name).message);
    const at = `${user}\0${keyOf(server)}`;
    // A new start replaces the server's open flow.
    for (const flow of [...this.#flows.values()]) if (flow.user === user && flow.server.name === server.name) await this.#end(flow);
    this.#ended.delete(at);
    const store = this.#store(user, server);
    let settings: McpOAuthSettings;
    try {
      settings = await this.#settings(user, server);
    } catch (error) {
      throw new Error(`Signing in to "${server.name}" failed: ${errorText(error)}`);
    }
    // The page the browser comes back to is the host's, written from what is true then: a code arrived, or none did and what the authorization server said. pi-mcp's own words are never shown.
    const listening =
      "listen" in options
        ? await listenForLoopbackSignIn({
            serverUrl: server.runs.address,
            store,
            settings,
            renderPage: (got: OAuthCallbackPage): string => options.page(got.ok ? { arrived: true } : { arrived: false, ...(got.details !== undefined ? { details: this.#clean(user, server, got.details) } : {}) }),
          })
        : undefined;
    const redirectUrl = ("redirect" in options ? options.redirect : undefined) ?? listening?.redirectUrl ?? pastedRedirect(settings);
    const stop = new AbortController();
    const signIn = { serverUrl: server.runs.address, store, settings, clientName: CLIENT_NAME, redirectUrl, fetch: this.fetchFor(user, server), signal: stop.signal };
    let started;
    try {
      started = await startMcpSignIn(signIn);
    } catch (error) {
      await listening?.callback.close();
      if (error instanceof SignInWaits) return { waits: [error.origin] };
      if (error instanceof ServerNotOn) throw new Error(error.message);
      throw new Error(`Signing in to "${server.name}" failed: ${this.#clean(user, server, errorText(error))}`);
    }
    if (started.kind === "authorized") {
      await listening?.callback.close();
      await this.#d.letGo(user, server);
      return { signedIn: true };
    }
    const flow: Flow = { id: crypto.randomUUID(), user, server, settings, redirectUrl, authorization: started, stop, ...(listening !== undefined ? { callback: listening.callback } : {}) };
    this.#flows.set(flow.id, flow);
    if (listening !== undefined) {
      // The browser on this machine comes back to the listener, and the flow finishes by itself.
      void waitForLoopbackSignIn({ callback: listening.callback, authorization: started, signal: stop.signal }).then(
        (response) => this.#complete(flow, response).catch(() => undefined),
        // The browser came back without a code (the authorization server refused, or the wait ran out): the flow ends, and says why. One ended here (finished by a paste, cancelled) is not this.
        async (error: unknown) => {
          if (this.#flows.get(flow.id) !== flow || stop.signal.aborted) return;
          this.#ended.set(`${user}\0${keyOf(server)}`, `Signing in to "${server.name}" failed: ${this.#clean(user, server, errorText(error))}`);
          await this.#end(flow);
        },
      );
    }
    return { flow: flow.id, url: started.authorizationUrl, redirect: redirectUrl };
  }

  /** The name of the server an open flow of the user's signs in to. */
  flowOf(user: string, flow: string): string | undefined {
    const open = this.#flows.get(flow);
    return open?.user === user ? open.server.name : undefined;
  }

  /** Finishes a flow with the address the browser ended at, pasted, or with what the host's route received. */
  async finish(user: string, flow: string, answer: { url: string } | { code: string; state: string; iss?: string }): Promise<ServerSignInState> {
    const open = this.#flows.get(flow);
    if (open === undefined || open.user !== user) throw new Error("That sign-in is no longer open: start it again.");
    const response = "url" in answer ? responseFromRedirectUrl(answer.url, open.authorization) : { code: answer.code, state: answer.state, ...(answer.iss !== undefined ? { iss: answer.iss } : {}) };
    await this.#complete(open, response);
    return this.state(open.user, open.server);
  }

  async #complete(flow: Flow, response: { code: string; state: string; iss?: string }): Promise<void> {
    if (this.#flows.get(flow.id) !== flow) throw new Error("That sign-in is no longer open: start it again.");
    const at = `${flow.user}\0${keyOf(flow.server)}`;
    // A finish, pasted or by the listener, asks the server's own switch first: while it is not on, nothing of the sign-in is sent, and the flow ends as a server not switched on.
    if (!(await this.#serverOn(flow.user, flow.server))) {
      const said = new ServerNotOn(flow.server.name).message;
      this.#ended.set(at, said);
      await this.#end(flow);
      throw new Error(said);
    }
    try {
      await completeMcpSignIn({ serverUrl: flow.server.runs.address, store: this.#store(flow.user, flow.server), settings: flow.settings, clientName: CLIENT_NAME, redirectUrl: flow.redirectUrl, fetch: this.fetchFor(flow.user, flow.server), signal: flow.stop.signal, authorization: flow.authorization, response });
    } catch (error) {
      if (error instanceof ServerNotOn) {
        this.#ended.set(at, error.message);
        await this.#end(flow);
        throw new Error(error.message);
      }
      const why = error instanceof SignInWaits ? `${error.origin} is not switched on.` : this.#clean(flow.user, flow.server, errorText(error));
      this.#ended.set(at, `Signing in to "${flow.server.name}" failed: ${why}`);
      await this.#end(flow);
      throw new Error(`Signing in to "${flow.server.name}" failed: ${why}`);
    }
    await this.#end(flow);
    await this.#d.letGo(flow.user, flow.server);
  }

  async cancel(user: string, flow: string): Promise<void> {
    const open = this.#flows.get(flow);
    if (open === undefined || open.user !== user) return;
    this.#ended.set(`${open.user}\0${keyOf(open.server)}`, "The sign-in was cancelled.");
    await this.#end(open);
  }

  /** Forgets a server's tokens and its registered client. */
  async out(user: string, server: McpServer): Promise<void> {
    if (!signsIn(server)) throw new Error(`The server "${server.name}" asks for no sign-in.`);
    for (const flow of [...this.#flows.values()]) if (flow.user === user && flow.server.name === server.name) await this.#end(flow);
    this.#held.set(`${user}\0${keyOf(server)}`, []);
    await this.#d.kept(user).save(keyOf(server), null);
    await this.#d.letGo(user, server);
  }

  async #end(flow: Flow): Promise<void> {
    this.#flows.delete(flow.id);
    flow.stop.abort();
    await flow.callback?.close();
  }

  #clean(user: string, server: McpServer, text: string): string {
    return this.#d.clean(text, this.secretsOf(user, server));
  }

  /** Ends every open flow: the harness is closing. */
  async close(): Promise<void> {
    await Promise.all([...this.#flows.values()].map((flow) => this.#end(flow)));
  }
}
