// The settings of the model layer (§13.2, §13.3; Appendix D.1 l.2416-2418; READINGS N-9), under
// `calls` in a config file: how long an answer that has begun may go silent, how long a provider has
// to answer a connection's test or list its models, how long a sign-in stays open; a test call's
// room, how much of a server's list of models is read, how much of a media address a refusal quotes,
// how long a failed sign-in's words are kept and how long any failure's words may be, and the length
// from which a secret is looked for anywhere in them; how a failed call is made again: how many
// times where its connection says nothing, the wait before the first try, how it grows, the longest
// it may be, whether a provider's own asked-for wait is kept to, and which kinds of failure; how long a
// provider is asked to keep a prompt in its cache; how long a connection's model that refused
// native tools is offered them as text, and one that refused a thinking level is sent the next
// one down; each connection's throttle (§13.2): its requests and
// tokens a minute and its calls at once, with the calls at once of a connection that sets none; and
// the connection and model a host's search by meaning has its vectors made on (§9.4, §10.5), none
// until he names one, with how many texts go in each of its requests.
// Times are in seconds, that last in minutes, the list in mebibytes; each key ends with its unit.
//
// What these govern often has no chat in view (a connection's test, a sign-in, a request passed
// through), so each is read at the levels every chat shares, shipped and global; the silent wait is
// read at an agent's chat's levels too. A throttle holds one connection across every agent, turn and
// job, so it is the same for every chat. An agent's thinking effort is set with its other settings
// (`agents.ts`): by its definition, and by its connection (`connections.<connection>.effort`).

import { worded } from "./entry";
import { MODELS_WORDS } from "./models-words";

/** The levels every chat shares. */
const SHARED = ["shipped", "global"] as const;

const NO_LIMIT = "no limit";

export const MODELS = worded(
  {
    // Appendix D.1 l.2417: an answer that goes silent is ended after 5 minutes.
    silentAfter: { key: "calls.silentAfterSeconds", takes: { type: "whole", least: 1 }, default: 300, orNone: true, none: "no limit", perConnection: false, at: "model.silentAfter", ms: true },
    // The owner's word of 18 Nov, "nothing should run silent": a provider that took a call and says nothing of it is a dead call. Five minutes, the lead's word: a call that has shown nothing for five minutes has failed. A front of a million tokens at the highest effort may take a while to begin; a connection that needs longer is given more here, or `~` for none.
    unansweredAfter: { key: "calls.unansweredAfterSeconds", takes: { type: "whole", least: 1 }, default: 300, orNone: true, none: "no limit", perConnection: false, at: "model.unansweredAfter", ms: true },
    providerWait: { key: "calls.providerWaitSeconds", takes: { type: "whole", least: 1 }, default: 60, perConnection: false, levels: SHARED, at: "model.providerWait", ms: true },
    signInOpen: { key: "calls.signInOpenSeconds", takes: { type: "whole", least: 1 }, default: 600, perConnection: false, levels: SHARED, at: "model.signInOpen", ms: true },
    // Enough for any provider's smallest answer (OpenAI asks at least 16), little enough to cost nothing to speak of.
    testRoom: { key: "calls.testRoomTokens", takes: { type: "whole", least: 1 }, default: 64, perConnection: false, levels: SHARED, at: "model.testRoom" },
    // Lists of hundreds of models run to a few megabytes; an answer without end would otherwise grow until the process is restarted.
    listMost: { key: "calls.maxModelListMiB", takes: { type: "whole", least: 1 }, default: 8, perConnection: false, levels: SHARED, at: "model.listMost" },
    quoted: { key: "calls.quotedChars", takes: { type: "whole", least: 0 }, default: 80, perConnection: false, levels: SHARED, at: "model.quoted" },
    // Long enough for a page that asks every few seconds, or one the user comes back to, to say why.
    signInWordsKept: { key: "calls.signInWordsKeptSeconds", takes: { type: "whole", least: 0 }, default: 600, perConnection: false, levels: SHARED, at: "model.signInWordsKept", ms: true },
    // A server's error body can be any length, and a page or a log line has no use for more.
    wordsMost: { key: "calls.maxFailureChars", takes: { type: "whole", least: 1 }, default: 2000, perConnection: false, levels: SHARED, at: "model.wordsMost" },
    // Today's 8: a secret this long is looked for anywhere in a text, a shorter one as a word of its own, where it can't be part of an ordinary word.
    secretFloor: { key: "calls.minSecretChars", takes: { type: "whole", least: 1 }, default: 8, perConnection: false, levels: SHARED, at: "model.secretFloor" },
    // Appendix D.1 l.2416: 1 second, then twice the wait before; a connection's own count of tries stands over `retries`. The owner's word of 18 Nov: a failed call is made again whenever in the call it failed, and nothing of how is fixed in code.
    retries: { key: "calls.retries", takes: { type: "whole", least: 0 }, default: 2, perConnection: false, levels: SHARED, at: "model.retries" },
    retryWait: { key: "calls.retryWaitSeconds", takes: { type: "whole", least: 0 }, default: 1, perConnection: false, levels: SHARED, at: "model.retryWait", ms: true },
    retryGrowth: { key: "calls.retryWaitGrowth", takes: { type: "number", least: 1 }, default: 2, perConnection: false, levels: SHARED, at: "model.retryGrowth" },
    // A minute: long enough for a provider that asks to slow down, short of a whole reply's hold and of Lumiverse's ten minutes of silence.
    retryMost: { key: "calls.maxRetryWaitSeconds", takes: { type: "whole", least: 0 }, default: 60, perConnection: false, levels: SHARED, at: "model.retryMost", ms: true },
    retryAsked: { key: "calls.retryWaitAsAsked", takes: { type: "yesNo" }, default: true, perConnection: false, levels: SHARED, at: "model.retryAsked" },
    // One switch for each kind of failure a try can help; a kind no try can help (no credit, a key refused, a request refused as invalid or too long, a call never sent) has none.
    retryOnConnection: { key: "calls.retryOn.connection", takes: { type: "yesNo" }, default: true, perConnection: false, levels: SHARED, at: "model.retryOn.connection" },
    retryOnTimeout: { key: "calls.retryOn.timeout", takes: { type: "yesNo" }, default: true, perConnection: false, levels: SHARED, at: "model.retryOn.timeout" },
    retryOnOverloaded: { key: "calls.retryOn.overloaded", takes: { type: "yesNo" }, default: true, perConnection: false, levels: SHARED, at: "model.retryOn.overloaded" },
    retryOnServer: { key: "calls.retryOn.server", takes: { type: "yesNo" }, default: true, perConnection: false, levels: SHARED, at: "model.retryOn.server" },
    retryOnOther: { key: "calls.retryOn.other", takes: { type: "yesNo" }, default: true, perConnection: false, levels: SHARED, at: "model.retryOn.other" },
    // The owner's word on a refused turn: a provider's refusal of a request under its own policy is no failure to throw an hour's turn away on. One plain try again, since one refused chain of three passed on its first, and each try can cost minutes of a long call.
    refusalRetries: { key: "calls.refusalRetries", takes: { type: "whole", least: 0 }, default: 1, perConnection: false, levels: SHARED, at: "model.refusalRetries" },
    // None until he names one: a refused call's run goes on on this connection, by its name or id, with its own model, once the tries above are spent.
    refusalFallback: { key: "calls.refusalFallback", takes: { type: "text" }, default: null, orNone: true, none: "none: the run ends on the refusal", perConnection: false, levels: SHARED, at: "model.refusalFallback" },
    // Series 1.2 (its plan's section 5.1): `auto` asks the long lifetime of what turns share while the chat is in play and the short one of the rest; each other value asks one lifetime of everything.
    cacheRetention: { key: "calls.cacheRetention", takes: { type: "oneOf", values: ["none", "short", "long", "auto"] }, default: "auto", perConnection: false, levels: SHARED, at: "model.cacheRetention" },
    // A connection's own, by its name or id, over `calls.cacheRetention`; an agent's definition's own stands over both (`agents.ts`).
    connectionCache: { key: "connections.<connection>.cacheRetention", takes: { type: "oneOf", values: ["none", "short", "long", "auto"] }, default: null, orNone: true, none: "as calls.cacheRetention says", perConnection: true, levels: SHARED, at: "model.cacheRetentions.<connection>" },
    // 4.111: deferred lower-price execution for calls nobody waits on right away (off as shipped); wait bound before falling back to immediate.
    deferred: { key: "calls.deferred", takes: { type: "yesNo" }, default: false, perConnection: false, levels: SHARED, at: "model.deferred" },
    connectionDeferred: { key: "connections.<connection>.deferred", takes: { type: "oneOf", values: ["on", "off"] }, default: null, orNone: true, none: "as calls.deferred says", perConnection: true, levels: SHARED, at: "model.deferredConnections.<connection>" },
    deferredWait: { key: "calls.deferredWaitSeconds", takes: { type: "whole", least: 1 }, default: 1800, perConnection: false, levels: SHARED, at: "model.deferredWait", ms: true },
    deferredWindow: { key: "calls.deferredWindow", takes: { type: "oneOf", values: ["15m", "1h", "24h"] }, default: null, orNone: true, none: "the provider's own", perConnection: false, levels: SHARED, at: "model.deferredWindow" },
    deferredPoll: { key: "calls.deferredPollSeconds", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "as the provider asks, or five seconds", perConnection: false, levels: SHARED, at: "model.deferredPoll", ms: true },
    // The owner's ruling (4.83): none set, nothing changes; a number set is given to pi-ai as set, the connection's own over the general one (call.ts `budgetsOf`). Unset, pi-ai's own number for the model holds.
    thinkingBudgetMinimal: { key: "calls.thinkingBudgets.minimal", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "the number built in for the model", perConnection: false, levels: SHARED, at: "model.thinkingBudgets.minimal" },
    thinkingBudgetLow: { key: "calls.thinkingBudgets.low", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "the number built in for the model", perConnection: false, levels: SHARED, at: "model.thinkingBudgets.low" },
    thinkingBudgetMedium: { key: "calls.thinkingBudgets.medium", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "the number built in for the model", perConnection: false, levels: SHARED, at: "model.thinkingBudgets.medium" },
    thinkingBudgetHigh: { key: "calls.thinkingBudgets.high", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "the number built in for the model", perConnection: false, levels: SHARED, at: "model.thinkingBudgets.high" },
    connectionThinkingBudgetMinimal: { key: "connections.<connection>.thinkingBudgets.minimal", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "as calls.thinkingBudgets.minimal says", perConnection: true, levels: SHARED, at: "model.connectionThinkingBudgets.<connection>.minimal" },
    connectionThinkingBudgetLow: { key: "connections.<connection>.thinkingBudgets.low", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "as calls.thinkingBudgets.low says", perConnection: true, levels: SHARED, at: "model.connectionThinkingBudgets.<connection>.low" },
    connectionThinkingBudgetMedium: { key: "connections.<connection>.thinkingBudgets.medium", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "as calls.thinkingBudgets.medium says", perConnection: true, levels: SHARED, at: "model.connectionThinkingBudgets.<connection>.medium" },
    connectionThinkingBudgetHigh: { key: "connections.<connection>.thinkingBudgets.high", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "as calls.thinkingBudgets.high says", perConnection: true, levels: SHARED, at: "model.connectionThinkingBudgets.<connection>.high" },
    // pi-ai's own numbers (`DEFAULT_CONTEXT_MARGIN`, `MIN_ANSWER_TOKENS`), given to it with every call (call.ts): the margin kept beside a reply's room against a count that came out low, the least reply the share of it may leave, and the answer's room beside a thinking budget.
    roomMarginTokens: { key: "calls.roomMarginTokens", takes: { type: "whole", least: 0 }, default: 4096, perConnection: false, levels: SHARED, at: "model.roomMarginTokens" },
    roomMarginShare: { key: "calls.roomMarginShare", takes: { type: "number", least: 0 }, default: 0.15, perConnection: false, levels: SHARED, at: "model.roomMarginShare" },
    roomMarginLeastReply: { key: "calls.roomMarginLeastReply", takes: { type: "whole", least: 0 }, default: 32768, perConnection: false, levels: SHARED, at: "model.roomMarginLeastReply" },
    // At least one token: an answer given no room beside its thinking is no answer, and Anthropic's API refuses a budget that is not below the reply's room.
    answerLeastTokens: { key: "calls.answerLeastTokens", takes: { type: "whole", least: 1 }, default: 1024, perConnection: false, levels: SHARED, at: "model.answerLeastTokens" },
    // One for every body shape: a budget under it is not sent, and where the room leaves less than it beside the answer's least the call goes without thinking (call.ts). Anthropic's API takes no budget under 1,024, so that is the advice.
    thinkingLeastTokens: { key: "calls.thinkingLeastTokens", takes: { type: "whole", least: 1 }, advise: { below: 1024 }, default: 1024, perConnection: false, levels: SHARED, at: "model.thinkingLeastTokens" },
    // A mark at the end of what a turn's request shares with the one the session's previous turn sent: the next turn reads that front, and writes it no more.
    cacheFront: { key: "calls.cacheFront", takes: { type: "yesNo" }, default: true, perConnection: false, levels: SHARED, at: "model.cacheFront" },
    // One read of an agent's front, asked for one token, where its cache is about to lapse while it works: one read of it against one write of it.
    cacheWarm: { key: "calls.cacheWarm", takes: { type: "yesNo" }, default: true, perConnection: false, levels: SHARED, at: "model.cacheWarm" },
    // Today's reads unless he asks otherwise: pi-ai's reckoning weighs money alone, and a cache lost costs the time of writing it again too.
    cacheWarmWhen: { key: "calls.cacheWarmWhen", takes: { type: "oneOf", values: ["always", "pays"] }, default: "always", perConnection: false, levels: SHARED, at: "model.cacheWarmWhen" },
    // pi-ai's own least saving (`CACHE_WARMING_MINIMUM_EXPECTED_SAVINGS`), measured from Pi's own use, in US dollars.
    cacheWarmMinSaving: { key: "calls.cacheWarmMinSavingUsd", takes: { type: "number", least: 0 }, default: 0.05, perConnection: false, levels: SHARED, at: "model.cacheWarmMinSaving" },
    // None: the model layer's own rule, pi-ai's (at nine tenths of the lifetime, ten seconds before its end at least).
    cacheWarmMargin: { key: "calls.cacheWarmMarginSeconds", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "a tenth of the lifetime, ten seconds at least", perConnection: false, levels: SHARED, at: "model.cacheWarmMargin", ms: true },
    // §13.2 "moved as it is": Build 1's 60 minutes, then native tools are tried again.
    toolRefusalMinutes: { key: "calls.toolRefusalMinutes", takes: { type: "whole", least: 0 }, default: 60, perConnection: false, levels: SHARED, at: "model.toolRefusalMinutes" },
    // As native tools are: a thinking level a connection's model refused is passed over for this long, then tried again.
    // One picture's fit to what a model takes is bounded, so a decode that never ends leaves the picture out rather than holding the work: a large photograph fits in well under a second.
    pictureFit: { key: "calls.pictureFitSeconds", takes: { type: "whole", least: 1 }, default: 20, perConnection: false, levels: SHARED, at: "model.pictureFit", ms: true },
    effortRefusalMinutes: { key: "calls.effortRefusalMinutes", takes: { type: "whole", least: 0 }, default: 60, perConnection: false, levels: SHARED, at: "model.effortRefusalMinutes" },
    // Today's `connections.throttles` and `connections.atOnce` (LumiAH provider.ts:606-660, 718-735), each none: a connection is held to nothing until he sets it.
    // By the connection's name or id, under `connections.<connection>.throttles`; `throttles.atOnce` holds for each connection that sets no number of its own.
    requestsPerMinute: { key: "connections.<connection>.throttles.requestsPerMinute", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: NO_LIMIT, perConnection: true, levels: SHARED, at: "model.throttles.connections.<connection>.requestsPerMinute" },
    tokensPerMinute: { key: "connections.<connection>.throttles.tokensPerMinute", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: NO_LIMIT, perConnection: true, levels: SHARED, at: "model.throttles.connections.<connection>.tokensPerMinute" },
    connectionAtOnce: { key: "connections.<connection>.throttles.atOnce", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: "as every connection", perConnection: true, levels: SHARED, at: "model.throttles.connections.<connection>.atOnce" },
    atOnce: { key: "throttles.atOnce", takes: { type: "whole", least: 1 }, default: null, orNone: true, none: NO_LIMIT, perConnection: false, levels: SHARED, at: "model.throttles.atOnce" },
    // §9.4, §10.5: nothing is searched by meaning until he names a connection for it, and a model on it.
    embeddingConnection: { key: "embedding.connection", takes: { type: "text" }, default: null, orNone: true, none: "no search by meaning", perConnection: false, levels: SHARED, at: "model.embedding.connection" },
    embeddingModel: { key: "embedding.model", takes: { type: "text" }, default: null, orNone: true, none: "none named", perConnection: false, levels: SHARED, at: "model.embedding.model" },
    // A few dozen texts a request: well under every provider's own most (Google's is 100).
    embeddingBatch: { key: "embedding.batch", takes: { type: "whole", least: 1 }, default: 64, perConnection: false, levels: SHARED, at: "model.embedding.batch" },
    // The size of one text as it is sent for its vectors, counted at the ratio its connection's name was last heard at (heard from chat calls on a connection of that name; embedding calls are not heard), else at `tokens.charsPerToken`; a longer text is embedded from its start, and itself kept whole. Just under the 8,191 tokens OpenAI's text-embedding-3 models take and the 8,192 of Mistral's; Google's take 2,048 and cut a longer text themselves; a local model that takes less is set here. None: each text is sent whole.
    embeddingInputTokens: { key: "embedding.inputTokens", takes: { type: "whole", least: 1 }, default: 8000, orNone: true, none: "each text sent whole", perConnection: false, levels: SHARED, at: "model.embedding.inputTokens" },
    // 4.106: nothing draws, and nothing is spent, until he names a connection and a model for pictures; the Connections page names them.
    picturesConnection: { key: "pictures.connection", takes: { type: "text" }, default: null, orNone: true, none: "no pictures", perConnection: false, levels: SHARED, at: "model.pictures.connection" },
    picturesModel: { key: "pictures.model", takes: { type: "text" }, default: null, orNone: true, none: "no pictures", perConnection: false, levels: SHARED, at: "model.pictures.model" },
    // For a model newer than pi's catalogue: one of the image APIs its connection's provider declares in pi-ai. A listed model is spoken to as the catalogue says, whatever this holds.
    picturesApi: { key: "pictures.api", takes: { type: "text" }, default: null, orNone: true, none: "as the list of models says", perConnection: false, levels: SHARED, at: "model.pictures.api" },
    // The price of each picture is his: none asks for the model's own size.
    picturesSize: { key: "pictures.size", takes: { type: "text" }, default: null, orNone: true, none: "the model's own", perConnection: false, at: "model.pictures.size" },
    picturesAspectRatio: { key: "pictures.aspectRatio", takes: { type: "text" }, default: null, orNone: true, none: "the model's own", perConnection: false, at: "model.pictures.aspectRatio" },
    // A picture to draw from is made smaller before it is sent where it is past these: its longer side, and its bytes as sent (the picture's own, not its base64). The defaults are Pi's numbers for fitting a picture to a model. Its file is never changed.
    picturesFromMaxSide: { key: "pictures.fromMaxSide", takes: { type: "whole", least: 1 }, default: 2000, orNone: true, none: "sent as large as it is", perConnection: false, at: "model.pictures.fromMaxSide" },
    picturesFromMaxBytes: { key: "pictures.fromMaxBytes", takes: { type: "whole", least: 1 }, default: 4718592, orNone: true, none: "sent at the size it is", perConnection: false, at: "model.pictures.fromMaxBytes" },
    picturesFolder: { key: "pictures.folder", takes: { type: "text" }, default: "pictures", perConnection: false, at: "model.pictures.folder" },
    // An agent that sees what it drew writes of it truly and can draw again; it holds the picture until it lets it go.
    picturesSeen: { key: "pictures.seen", takes: { type: "yesNo" }, default: true, perConnection: false, at: "model.pictures.seen" },
    // A picture is no stream: a try of a minute or two is ordinary, five minutes with nothing is a dead call. Its own, so that a shorter silence for chat calls never ends a picture.
    picturesWait: { key: "pictures.waitSeconds", takes: { type: "whole", least: 1 }, default: 300, perConnection: false, at: "model.pictures.wait", ms: true },
  },
  MODELS_WORDS,
);
