// Signing in to any provider pi-ai has a sign-in for (`auth.oauth`), through pi-ai's own flows, on
// the path a page can finish wherever it is open: the page shows the flow's address, the user signs
// in wherever their browser is, and either pastes back what the provider gave them (the code it
// shows, or the address its sign-in sent the browser to, which fails to open unless the browser runs
// on this machine, where the flow's own listener catches it and finishes by itself), or enters at
// that address the code the page shows, and the flow finishes by itself once the provider has it.
//
// What a flow asks is answered here: a choice of way, with the way a page on any machine can finish
// (`PAGE_WAYS`, by pi-ai's own ids for its ways: pi-ai's choices say what a way needs of the user
// only in words of its own); the one question before a flow begins the layer knows (GitHub
// Copilot's enterprise domain, `ASKED_BEFORE`), with nothing, which the flow reads as its provider's
// own address, and any other question as one a page can't answer; the paste, with what the page
// pastes. pi-ai's words in a flow (its progress, its choices' labels, its prompts) reach nobody.
//
// One flow at a time for each provider (some listen on a fixed port), and a flow left open expires
// after `calls.signInOpenSeconds`. The tokens a flow gets are kept with the book's secrets (book.ts),
// and pi-ai renews them by itself as calls need them. Why a flow ended without signing in is kept
// for `calls.signInWordsKeptSeconds`, so a page that asks how the sign-in stands can say it. A
// sign-in has no chat in view: its settings are read at the levels every chat shares, as each is used.

import type { AuthInteraction, MutableModels } from "@earendil-works/pi-ai";
import type { SignInApi, SignInProvider, SignInStart, SignInState } from "../contract";
import type { ModelSettings } from "../harness/settings";
import { MODELS } from "../harness/settings/models";
import type { Book } from "./book";
import type { ProviderKind } from "./kinds";
import { kindOf } from "./kinds";
import type { SecretTerms } from "./words";
import { durationWords, errorWords, failureWords, redact, settingWords } from "./words";

export interface SignInDeps {
  pi: MutableModels;
  book: Book;
  id(): string;
  uuid(): string;
  now(): number;
  log(text: string): void;
  /** Takes out of the environment what the SDKs under pi-ai read in it for themselves (index.ts), as each sign-in begins. */
  unsteer(): void;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** The model layer's settings at the levels every chat shares, read as each is used, so a change holds from the next. */
  settings(): Promise<ModelSettings>;
  /** The name the app introduces itself by where a sign-in shows one (OpenAI's page). */
  appName: string;
}

/**
 * The ways of pi-ai's sign-ins a page on any machine can finish, by pi-ai's own ids, the first of a
 * choice's that is here chosen: Anthropic's copy-code login, Codex's device code, Radius's device
 * code. A choice that holds none of these is ended in the layer's words (a test fails at a pin whose
 * flows ask one, so that a moved pin is caught).
 */
export const PAGE_WAYS: readonly string[] = ["copy_code", "device_code", "device-code"];

/**
 * The providers whose sign-in asks a question of its own before it starts that the layer knows and
 * answers with nothing: GitHub Copilot's enterprise domain, which empty is github.com. Any other
 * question ends the flow as one a page can't answer (a test fails at a pin whose flows ask one, so
 * that no sign-in is started with an empty answer to a question nobody read).
 */
export const ASKED_BEFORE: readonly string[] = ["github-copilot"];

/** What a user should know of a sign-in before the steps, by provider: what the sign-in does past signing in. */
const BEFORE: Readonly<Record<string, string>> = {
  anthropic:
    "Requests on this sign-in go to Anthropic the way Claude Code sends them: the line of the file .prompts/signin-line.md (as shipped, Claude Code's own line) goes first in the system prompt, and tools that share a name with one of Claude Code's are named the way Claude Code writes them.",
  "github-copilot": "Signing in also turns on, in your GitHub Copilot settings, every model Copilot offers your account. It signs in at github.com alone: an account on a company's own GitHub address can't be signed in to here.",
};

/** What a user does to finish a sign-in, in words. */
function stepsOf(name: string, start: Opened): string {
  if (start.code !== undefined) return `Open the address, sign in to ${name}, and enter this code there: ${start.code}. Nothing is pasted here: the sign-in finishes by itself once ${name} has taken the code.`;
  if (start.paste === "address") return `Open the address and sign in to ${name}. Your browser then goes to an address starting with ${start.back ?? ""}. Where that page doesn't open, copy the whole address from the browser's address bar and paste it here. Where the browser runs on this machine, the sign-in finishes by itself.`;
  return `Open the address, sign in to ${name}, then paste here the code it shows you.`;
}

/** pi-ai's report that a sign-in could not listen on its port. */
const PORT_IN_USE = /\bPort (\d+) is in use\b/;

/** A token exchange's report of what went wrong inside a long report (its address, the request, a stack): its status and body are what a user can act on. */
const EXCHANGE_FAILURE = /status=(\d{3}); url=[^;]*; body=([\s\S]*?)(?:; stack=|$)/;
/** A report of an answer pi-ai took but couldn't read quotes that answer, and its parser's words after it quote it again: it may hold the new tokens. */
const QUOTES_ANSWER = /\bbody=/;

/** A failed sign-in's words: the provider's status and message where the flow reported them, with no secret in them, cut to `calls.maxFailureChars` characters; of a report that quotes an answer it couldn't read, only its first sentence; a port in use, said in the layer's own words. */
function failure(error: unknown, name: string, secrets: Iterable<string>, terms: SecretTerms): string {
  const text = errorWords(error);
  const port = PORT_IN_USE.exec(text);
  if (port) return `port ${port[1]} on this machine, where ${name}'s sign-in comes back to, is in use by another sign-in still open or by another program: close that`;
  const exchange = EXCHANGE_FAILURE.exec(text);
  const report = text.split("; stack=")[0] ?? text;
  const words = exchange ? failureWords(`${exchange[1]}: ${exchange[2]}`) : failureWords(QUOTES_ANSWER.test(report) ? (report.split(" url=")[0] ?? report) : report);
  return redact(words, secrets, terms);
}

/** The address a sign-in's provider sends the browser back to where it is on this machine (a flow's own listener), from the address the flow opens: the user then pastes the address his browser ended at, not a code. */
function loopbackOf(url: string): string | undefined {
  for (const value of new URL(url).searchParams.values()) {
    const back = URL.parse(value);
    if (back !== null && (back.protocol === "http:" || back.protocol === "https:") && (back.hostname === "127.0.0.1" || back.hostname === "localhost" || back.hostname === "[::1]")) return `${back.origin}/`;
  }
  return undefined;
}

/** What a started flow tells the page, its note aside: the address, what is pasted, the code entered there, and the loopback address the browser goes back to. */
type Opened = Omit<SignInStart, "flow" | "note"> & { back?: string };

interface Flow {
  id: string;
  provider: SignInProvider;
  name: string;
  stop: AbortController;
  /** What the user pastes, for the flow's prompt for it. */
  pasted: PromiseWithResolvers<string>;
  /** The flow's end: signed in, or why not. */
  done: Promise<void>;
  timer: unknown;
}

export function createSignIn(deps: SignInDeps): SignInApi & { close(): void } {
  const flows = new Map<string, Flow>();
  /** Each provider's latest flow: one started before it that ends later leaves no words over it. */
  const latest = new Map<SignInProvider, string>();
  /** Why each provider's latest flow ended without signing in, and when. */
  const ended = new Map<SignInProvider, { why: string; at: number }>();

  const openFlow = (provider: SignInProvider): Flow | undefined => [...flows.values()].find((f) => f.provider === provider);

  /** The kind a sign-in is asked of: one offered that has a sign-in, else refused in words that say why. */
  const signingIn = (provider: SignInProvider): ProviderKind => {
    const kind = typeof provider === "string" ? kindOf(provider) : undefined;
    if (kind === undefined) throw new Error(`"${String(provider)}" isn't a provider that is offered.`);
    if (!kind.auth.includes("signin")) throw new Error(`${kind.name} has no sign-in.`);
    return kind;
  };

  /** The words for a flow that ended without signing in, kept for `state` while it is its provider's latest. */
  const endedWith = (flow: Flow, why: string): string => {
    const words = `The ${flow.name} sign-in didn't finish: ${why.replace(/[\s.]+$/, "")}. Start it again.`;
    if (latest.get(flow.provider) === flow.id) ended.set(flow.provider, { why: words, at: deps.now() });
    return words;
  };

  /** Ends a flow: its prompt and its flow are stopped with `why`, it is no longer open, and `state` says why at once. */
  const end = (flow: Flow, why: string): void => {
    if (flows.get(flow.id) !== flow) return;
    flows.delete(flow.id);
    deps.clearTimeout(flow.timer);
    endedWith(flow, why);
    const reason = new Error(why);
    flow.pasted.reject(reason);
    flow.stop.abort(reason);
  };

  const stateOf = async (provider: SignInProvider): Promise<SignInState> => {
    signingIn(provider);
    const credential = await deps.book.signin(provider);
    const last = ended.get(provider);
    if (last !== undefined && deps.now() - last.at >= (await deps.settings()).signInWordsKept) ended.delete(provider);
    return { provider, signedIn: credential !== undefined, until: credential?.expires ?? null, flow: openFlow(provider)?.id ?? null, ended: ended.get(provider)?.why ?? null };
  };

  return {
    async start(provider) {
      const kind = signingIn(provider);
      // What would steer a sign-in is taken out of the environment as it begins (index.ts).
      deps.unsteer();
      const id = deps.id();
      // A new flow clears the words of the last one's end, and an earlier flow that ends from here on leaves none.
      latest.set(provider, id);
      ended.delete(provider);
      const earlier = openFlow(provider);
      if (earlier !== undefined) end(earlier, "A new sign-in was started in its place.");
      const device = await deps.book.device(deps.uuid);
      const openMs = (await deps.settings()).signInOpen;
      const stop = new AbortController();
      const pasted = Promise.withResolvers<string>();
      // A flow that ends before anything is pasted leaves this promise unread.
      pasted.promise.catch(() => undefined);
      const opened = Promise.withResolvers<Opened>();
      let answered = false;
      const interaction: AuthInteraction = {
        signal: stop.signal,
        async prompt(p) {
          if (p.type === "select") {
            // A choice of way: the one a page on any machine can finish.
            const way = PAGE_WAYS.find((w) => p.options.some((o) => o.id === w));
            if (way === undefined) throw new Error("The sign-in offered no way to finish it from a page.");
            return way;
          }
          // The one question before the flow begins the layer knows (`ASKED_BEFORE`): nothing, which the flow reads as its provider's own address.
          if (p.type === "text" && !answered && ASKED_BEFORE.includes(provider)) {
            answered = true;
            return "";
          }
          if (p.type !== "manual_code") throw new Error("The sign-in asked for something a page can't give it.");
          // A flow stops asking when its own listener caught the browser first.
          p.signal?.addEventListener("abort", () => pasted.reject(p.signal?.reason), { once: true });
          return pasted.promise;
        },
        notify(event) {
          if (event.type === "auth_url") {
            const back = loopbackOf(event.url);
            opened.resolve({ url: event.url, paste: back !== undefined ? "address" : "code", ...(back !== undefined ? { back } : {}) });
          }
          if (event.type === "device_code") opened.resolve({ url: event.verificationUri, paste: null, code: event.userCode });
        },
      };
      const flow: Flow = {
        id,
        provider,
        name: kind.name,
        stop,
        pasted,
        done: Promise.resolve(),
        timer: deps.setTimeout(() => {
          const open = flows.get(id);
          if (open !== undefined) end(open, `The sign-in was left open longer than ${durationWords(openMs)}. ${settingWords(MODELS.signInOpen)} says how long a sign-in stays open.`);
        }, openMs),
      };
      flow.done = deps.pi.login(provider, "oauth", interaction, { getDeviceId: () => device, agentName: deps.appName }).then(
        () => {
          if (flows.get(id) === flow) {
            flows.delete(id);
            deps.clearTimeout(flow.timer);
          }
          ended.delete(provider);
          deps.log(`signed in to ${kind.name}`);
        },
        async (error: unknown) => {
          const why = flow.stop.signal.aborted ? errorWords(flow.stop.signal.reason) : failure(error, kind.name, [...(await deps.book.secretValues())], await deps.settings());
          if (flows.get(id) === flow) {
            flows.delete(id);
            deps.clearTimeout(flow.timer);
          }
          throw new Error(endedWith(flow, why));
        },
      );
      // Read by `finish`, or by nobody when the flow is let go.
      flow.done.catch(() => undefined);
      flows.set(id, flow);
      const { back, ...shown } = await Promise.race([opened.promise, flow.done.then(() => Promise.reject(new Error(`The ${kind.name} sign-in ended without an address to open.`)))]);
      const before = Object.hasOwn(BEFORE, provider) ? BEFORE[provider] : undefined;
      const steps = stepsOf(kind.name, { ...shown, ...(back !== undefined ? { back } : {}) });
      return { flow: id, ...shown, note: before === undefined ? steps : `${before} ${steps}` };
    },

    async finish(flowId, code) {
      const flow = flows.get(flowId);
      if (flow === undefined) throw new Error("This sign-in is no longer open: start it again.");
      if (typeof code !== "string" || code.trim() === "") throw new Error("Paste what the provider gave you after you signed in.");
      flow.pasted.resolve(code.trim());
      await flow.done;
      return stateOf(flow.provider);
    },

    async cancel(flowId) {
      const flow = flows.get(flowId);
      if (flow !== undefined) end(flow, "The sign-in was cancelled.");
    },

    async out(provider) {
      const kind = signingIn(provider);
      const open = openFlow(provider);
      if (open !== undefined) end(open, "Signed out.");
      await deps.pi.logout(provider);
      deps.log(`signed out of ${kind.name}`);
    },

    state: stateOf,

    close() {
      for (const flow of [...flows.values()]) end(flow, "Stopping.");
    },
  };
}
