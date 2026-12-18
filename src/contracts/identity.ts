// PLAN §4, 2.1.1.2. Packaging identity for verified host pins across Bun and Node.
// Uses runtime builtin lookup so browser bundles (`rph-app.js`) import zero `node:*` modules.
import type * as FsMod from "node:fs";
import type * as PathMod from "node:path";
import type * as UrlMod from "node:url";

export interface BuildIdentity {
  readonly version: string;
  readonly type: "alpha" | "beta" | "rc" | "stable";
  readonly commit: string;
  readonly tag: string;
  readonly series: string;
  readonly release: string;
  readonly build: string;
}

/** The host verifies the installed tree against commit and independently peels tag to tagCommit. */
export type BuildProvenance = Pick<BuildIdentity, "version" | "type" | "commit" | "tag"> & {
  readonly tagCommit: string;
};

type BuiltinProcess = { getBuiltinModule?(id: string): unknown };

function nodeBuiltins(): { fs: typeof FsMod; path: typeof PathMod; url: typeof UrlMod } {
  const get = (globalThis as { process?: BuiltinProcess }).process?.getBuiltinModule;
  if (typeof get !== "function") throw new Error("node_runtime_required");
  return {
    fs: get("node:fs") as typeof FsMod,
    path: get("node:path") as typeof PathMod,
    url: get("node:url") as typeof UrlMod,
  };
}

function read(root: string, file: string): string {
  const { fs, path } = nodeBuiltins();
  const full = path.join(root, file);
  if (!fs.lstatSync(full).isFile()) throw new Error(file);
  return fs.readFileSync(full, "utf8");
}

function named(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value && !/[\r\n"]/.test(value);
}

/** Also used before tagging, when no commit can yet be recorded in the package. */
export function metadata(root: string, version: string, type: BuildIdentity["type"]) {
  const actual = read(root, "VERSION").replace(/\r?\n$/, "");
  const parts = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\.([1-9]\d*)\.(\d{2})$/.exec(actual);
  if (!parts || actual !== version || !Number.isSafeInteger(Number(parts[4]))) throw new Error("VERSION");
  if (!["alpha", "beta", "rc", "stable"].includes(type)) throw new Error("type");
  const seriesKey = parts[1] + "." + parts[2];
  const releaseKey = seriesKey + "." + parts[3];
  const pkg = JSON.parse(read(root, "package.json"));
  if (pkg.name !== "rp-harness" || pkg.version !== releaseKey) throw new Error("package.json");

  const names = JSON.parse(read(root, "names.json"));
  const series: unknown = names.series?.[seriesKey];
  const release: unknown = names.releases?.[releaseKey];
  const builds: unknown = names.builds;
  if (!named(series) || !named(release) || !Array.isArray(builds) || !builds.length || !builds.every(named)) {
    throw new Error("names.json");
  }
  const build: string = builds[(Number(parts[4]) - 1) % builds.length];
  const headings = read(root, "CHANGELOG.md").split(/\r?\n/).filter(line => line.startsWith("## "));
  const title = '"' + build + '"';
  const prefix = "## " + version + " ";
  const published = prefix + title + " (" + type + "), ";
  const patch = prefix + "(patch of " + title + ", " + type + "), ";
  const first = headings[0] ?? "";
  const expected = parts[5] !== "00" && first.startsWith(patch) ? patch : published;
  if (!first.startsWith(expected) || !first.slice(expected.length).trim() ||
      headings.slice(1).some(line => line === prefix.trimEnd() || line.startsWith(prefix))) {
    throw new Error("CHANGELOG.md");
  }
  return { version, type, series, release, build };
}

export function installedIdentity(root: string, pin: BuildProvenance): BuildIdentity {
  const { version, type, commit, tag, tagCommit } = pin;
  const fields = metadata(root, version, type);
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit) || commit !== tagCommit) throw new Error("commit");
  if (tag !== "v" + version + (type === "stable" ? "" : "-" + type)) throw new Error("tag");
  if (read(root, ".bun-tag").trim() !== "TheLiquorPriest-RPHarness-" + commit.slice(0, 7)) throw new Error(".bun-tag");
  return Object.freeze({ ...fields, commit, tag });
}

/** Package the verified installation that supplied this contract. Embed only the returned value. */
export function buildIdentity(pin: BuildProvenance): BuildIdentity {
  const { path, url } = nodeBuiltins();
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  return installedIdentity(path.resolve(here, "../.."), pin);
}
