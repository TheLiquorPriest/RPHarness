// A model an earlier pin of pi-ai listed and the pinned one no longer does, as that earlier catalogue
// had it (`carried-models.json`, made by `scripts/carried-models.ts` at each move of the pin, which
// says which moves it holds). A connection that runs on such a model goes on as it did: its call is
// shaped by the model's last known entry whole (its API, compatibility flags, inputs, prompt cache,
// input limits and thinking levels), and its figures are told as an earlier catalogue's (`earlier`).
// Read only where pi's catalogue as pinned has no entry for the model, and before what the
// connection's server reported.
import type { Api, Model } from "@earendil-works/pi-ai";
import table from "./carried-models.json";

/** The file: each move of the pin it was made at, and the carried models by provider, keyed as pi-ai keys them (`<type>:<id>`). */
interface CarriedFile {
  made: { earlier: string; pinned: string }[];
  models: Record<string, Record<string, { earlier: string; model: Model<Api> }>>;
}

const CARRIED = table as unknown as CarriedFile;

/** The chat model `id` of `provider` as an earlier catalogue of pi-ai had it, where one did; none for any other. */
export function carriedModel(provider: string, id: string): Model<Api> | undefined {
  const models = Object.hasOwn(CARRIED.models, provider) ? CARRIED.models[provider] : undefined;
  const key = `chat:${id}`;
  return models !== undefined && Object.hasOwn(models, key) ? models[key]?.model : undefined;
}
