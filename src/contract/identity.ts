// Packaging identity (§5.8). Pi has no knowledge of this package's version, names or Git tags.
// Read the installed files only when the host packages a verified pin.
import { lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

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

function read(root: string, file: string): string {
  const path = join(root, file);
  if (!lstatSync(path).isFile()) throw new Error(file);
  return readFileSync(path, "utf8");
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
  return installedIdentity(resolve(import.meta.dir, "../.."), pin);
}
