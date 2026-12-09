// The models an earlier pin of pi-ai listed and the pinned one does not, carried for the connections
// that run on them (`src/model/carried.ts`): run at each move of the pin, with the pi-ai the pin moves
// from and the one it moves to, it adds to `src/model/carried-models.json` every model of every
// provider the earlier catalogue lists and the pinned one does not, each whole as the earlier
// catalogue had it, and the move it was carried at. An entry the pinned catalogue lists again is
// taken out: the pinned catalogue is read first, so it would never be read. What the file held before
// stays, so a model dropped at an earlier move keeps its figures through every later one.
//
//   bun scripts/carried-models.ts <earlier pi-ai folder> <pinned pi-ai folder>
//
// Each folder is an installed `@earendil-works/pi-ai` (its `package.json` and `dist/providers/data/`).
import { readdirSync } from "node:fs";
import { join } from "node:path";

/** One catalogue file as pi-ai ships it: each API's models, keyed `<type>:<id>`. */
type Catalogue = Record<string, Record<string, Record<string, unknown>>>;

/** A model carried: the earlier pi-ai's version that listed it last, and its entry whole. */
interface Carried {
  earlier: string;
  model: Record<string, unknown>;
}

/** The file: each move it was made at, and the carried models by provider, each keyed as pi-ai keys it (`<type>:<id>`). */
interface CarriedFile {
  made: { earlier: string; pinned: string }[];
  models: Record<string, Record<string, Carried>>;
}

const OUT = join(import.meta.dir, "..", "src", "model", "carried-models.json");

async function versionOf(folder: string): Promise<string> {
  const pkg = (await Bun.file(join(folder, "package.json")).json()) as { version: string };
  return pkg.version;
}

/** Every model of a pi-ai's catalogue, by provider and key. */
async function catalogueOf(folder: string): Promise<Map<string, Map<string, Record<string, unknown>>>> {
  const data = join(folder, "dist", "providers", "data");
  const out = new Map<string, Map<string, Record<string, unknown>>>();
  for (const name of readdirSync(data).sort()) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    const catalogue = (await Bun.file(join(data, name)).json()) as Catalogue;
    for (const models of Object.values(catalogue)) {
      for (const [key, model] of Object.entries(models)) {
        const provider = typeof model.provider === "string" ? model.provider : name.slice(0, -".json".length);
        let ofProvider = out.get(provider);
        if (ofProvider === undefined) out.set(provider, (ofProvider = new Map()));
        ofProvider.set(key, model);
      }
    }
  }
  return out;
}

/** A value with every object's keys in order, so the file changes only where its content does. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
  );
}

const [earlierFolder, pinnedFolder] = process.argv.slice(2);
if (earlierFolder === undefined || pinnedFolder === undefined) throw new Error("Give the earlier pi-ai folder and the pinned one.");
const earlier = await versionOf(earlierFolder);
const pinned = await versionOf(pinnedFolder);
const before = await catalogueOf(earlierFolder);
const now = await catalogueOf(pinnedFolder);
const file: CarriedFile = (await Bun.file(OUT).exists()) ? ((await Bun.file(OUT).json()) as CarriedFile) : { made: [], models: {} };

let added = 0;
let removed = 0;
for (const [provider, models] of Object.entries(file.models)) {
  for (const key of Object.keys(models)) {
    if (now.get(provider)?.has(key) !== true) continue;
    delete models[key];
    removed += 1;
  }
  if (Object.keys(models).length === 0) delete file.models[provider];
}
for (const [provider, models] of before) {
  for (const [key, model] of models) {
    if (now.get(provider)?.has(key) === true) continue;
    file.models[provider] ??= {};
    file.models[provider][key] = { earlier, model };
    added += 1;
  }
}
file.made.push({ earlier, pinned });
await Bun.write(OUT, `${JSON.stringify(sorted(file), null, 2)}\n`);
console.log(`${earlier} -> ${pinned}: ${added} carried, ${removed} listed again and taken out; ${OUT}`);
