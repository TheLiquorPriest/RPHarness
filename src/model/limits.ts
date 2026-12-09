// A model's figures (STANDALONE-PLAN P19, §13.3; §4.2 l.252): how many tokens it reads in one call
// (its context window), the longest reply it writes in one, whether it takes pictures, audio and
// video, and its price (dollars per million tokens of each kind, as pi-ai's `Model["cost"]` holds
// it, which pi-ai prices every call by). pi's catalogue lists the window, the reply, pictures and the
// price for every model it knows, and those are the defaults; it says nothing of audio or video
// (what a model takes in is text and pictures to it). Each one is resolved on its own, from the
// first of these that gives it:
//
// 1. what the user entered for the model on its connection: an entry governs wherever it is set;
// 2. pi's catalogue as pinned, for a model it lists (a number above 0: pi-ai writes 0 for "not known");
// 3. an earlier catalogue of pi's, for a model it listed and the pinned one no longer does
//    (carried.ts): its last known figures, told as such (`earlier`);
// 4. what the connection's server reported when it listed its models;
// 5. nobody: the figure is unknown, listed as asked for so the Connections page asks for it, and
//    whoever needs it must handle that. The layer never puts a figure of its own in its place: a
//    model nobody has said takes pictures is not known to (C26). Audio and video are not asked for:
//    nobody's word on them refuses nothing.

import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelCost, ModelFigure, ModelFigureSource, ModelLimit, ModelLimits, ModelLimitsEntry, ModelMedia, ModelPictures } from "../contract";
import { isRecord } from "../contract/json";
import { isTokenCount } from "./json";

type Catalogued = Pick<Model<Api>, "contextWindow" | "maxTokens" | "input" | "cost">;

function firstOf(entered: number | undefined, listed: number | undefined, carried: number | undefined, reported: number | undefined): ModelLimit | null {
  if (isTokenCount(entered)) return { tokens: entered, from: "user" };
  if (isTokenCount(listed)) return { tokens: listed, from: "pi" };
  if (isTokenCount(carried)) return { tokens: carried, from: "earlier" };
  if (isTokenCount(reported)) return { tokens: reported, from: "connection" };
  return null;
}

/** Whether a model takes audio, or video: the user's entry, else the server's report; null where neither says. */
function mediaOf(entered: boolean | undefined, reported: boolean | undefined): ModelMedia | null {
  if (entered !== undefined) return { takes: entered, from: "user" };
  if (reported !== undefined) return { takes: reported, from: "connection" };
  return null;
}

/** Whether a catalogue prices its model: pi-ai writes 0 for a price it does not know, so an entry whose every price is 0 (its tiers' too) gives none. */
function cataloguePrices(cost: Catalogued["cost"]): boolean {
  return [cost, ...(cost.tiers ?? [])].some((rates) => rates.input > 0 || rates.output > 0 || rates.cacheRead > 0 || rates.cacheWrite > 0);
}

/** A model's price: the user's entry, else pi's catalogue, else an earlier catalogue's, else the server's listing; null where none gives one. A 0 the user entered or the server listed is a price; a catalogue's 0 throughout is none (`cataloguePrices`). */
function costOf(entered: ModelLimitsEntry["cost"], listed: Catalogued | undefined, carried: Catalogued | undefined, reported: ModelLimitsEntry["cost"]): ModelCost | null {
  const given = (cost: NonNullable<ModelLimitsEntry["cost"]>, from: ModelFigureSource): ModelCost => ({ input: cost.input, output: cost.output, cacheRead: cost.cacheRead ?? 0, cacheWrite: cost.cacheWrite ?? 0, from });
  if (entered !== undefined) return given(entered, "user");
  if (listed !== undefined && cataloguePrices(listed.cost)) return given(listed.cost, "pi");
  if (carried !== undefined && cataloguePrices(carried.cost)) return given(carried.cost, "earlier");
  if (reported !== undefined) return given(reported, "connection");
  return null;
}

/**
 * A model's figures (see the head of this file): `listed`, pi's catalogue entry for it, if pi lists
 * it; `reported`, what its connection's server said; `entered`, what the user entered; `carried`,
 * an earlier catalogue's entry, where the pinned one has none.
 */
export function limitsOf(listed: Catalogued | undefined, reported: ModelLimitsEntry | undefined, entered: ModelLimitsEntry | undefined, carried: Catalogued | undefined): ModelLimits {
  const contextWindow = firstOf(entered?.contextWindow, listed?.contextWindow, carried?.contextWindow, reported?.contextWindow);
  const maxTokens = firstOf(entered?.maxTokens, listed?.maxTokens, carried?.maxTokens, reported?.maxTokens);
  const pictures: ModelPictures | null =
    entered?.pictures !== undefined
      ? { takes: entered.pictures, from: "user" }
      : listed !== undefined
        ? { takes: listed.input.includes("image"), from: "pi" }
        : carried !== undefined
          ? { takes: carried.input.includes("image"), from: "earlier" }
          : reported?.pictures !== undefined
            ? { takes: reported.pictures, from: "connection" }
            : null;
  const asked: ModelFigure[] = [...(contextWindow === null ? ["contextWindow" as const] : []), ...(maxTokens === null ? ["maxTokens" as const] : []), ...(pictures === null ? ["pictures" as const] : [])];
  return { contextWindow, maxTokens, pictures, audio: mediaOf(entered?.audio, reported?.audio), video: mediaOf(entered?.video, reported?.video), cost: costOf(entered?.cost, listed, carried, reported?.cost), asked };
}

/** The first of a model entry's fields that holds a number of tokens. */
function countIn(entry: Record<string, unknown>, fields: readonly string[]): number | undefined {
  for (const field of fields) {
    const value = entry[field];
    if (isTokenCount(value)) return value;
  }
  return undefined;
}

/** The fields a server's list of models gives a model's context window in: OpenRouter's and Together's, Groq's, vLLM's, Mistral's. */
const WINDOW_FIELDS = ["context_length", "context_window", "max_model_len", "max_context_length"];
/** The fields it gives the longest reply in: Groq's; OpenRouter gives it under `top_provider`. */
const REPLY_FIELDS = ["max_completion_tokens", "max_output_tokens"];

/** A price per token as a server's list gives it (OpenRouter's `pricing`, a decimal in a string), per million tokens; none where it is no price (OpenRouter writes `-1` for a price that varies). */
function perMillion(value: unknown): number | undefined {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : Number.NaN;
  // Rounded to twelve figures, so that the float the scaling leaves (3e-6 to 2.9999999999999996) is the price the server wrote.
  return Number.isFinite(n) && n >= 0 ? Number((n * 1_000_000).toPrecision(12)) : undefined;
}

/** What a server's list says of a model's price (OpenRouter's `pricing`: `prompt`, `completion`, `input_cache_read`, `input_cache_write`, per token); none where it gives no price for tokens sent and written. */
function listedCost(entry: Record<string, unknown>): ModelLimitsEntry["cost"] {
  const pricing = isRecord(entry.pricing) ? entry.pricing : undefined;
  if (pricing === undefined) return undefined;
  const input = perMillion(pricing.prompt);
  const output = perMillion(pricing.completion);
  if (input === undefined || output === undefined) return undefined;
  const cacheRead = perMillion(pricing.input_cache_read);
  const cacheWrite = perMillion(pricing.input_cache_write);
  return { input, output, ...(cacheRead !== undefined ? { cacheRead } : {}), ...(cacheWrite !== undefined ? { cacheWrite } : {}) };
}

/** What one model's entry in a server's list of models says of its figures; empty where it says nothing. Whether it takes pictures, audio and video, from OpenRouter's list of what it takes in (`architecture.input_modalities`); its price, from OpenRouter's `pricing`. */
export function reportedOf(entry: Record<string, unknown>): ModelLimitsEntry {
  const top = isRecord(entry.top_provider) ? entry.top_provider : {};
  const contextWindow = countIn(entry, WINDOW_FIELDS) ?? countIn(top, ["context_length"]);
  const maxTokens = countIn(entry, REPLY_FIELDS) ?? countIn(top, REPLY_FIELDS);
  const takesIn = isRecord(entry.architecture) ? entry.architecture.input_modalities : undefined;
  const takes = Array.isArray(takesIn) ? { pictures: takesIn.includes("image"), audio: takesIn.includes("audio"), video: takesIn.includes("video") } : {};
  const cost = listedCost(entry);
  return { ...(contextWindow !== undefined ? { contextWindow } : {}), ...(maxTokens !== undefined ? { maxTokens } : {}), ...takes, ...(cost !== undefined ? { cost } : {}) };
}
