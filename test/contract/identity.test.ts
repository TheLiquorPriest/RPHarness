// Invented package and pin, with the tracked name list (§5.8).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildIdentity, type BuildProvenance } from "rp-harness/contract";
import names from "../../names.json";
import { installedIdentity, metadata } from "../../src/contract/identity";

const commit = "abcd1234".repeat(5);
const pin: BuildProvenance = {
  version: "1.2.2.5.01", type: "alpha", tag: "v1.2.2.5.01-alpha", commit, tagCommit: commit,
};
let root: string;
function put(file: string, value: string) {
  writeFileSync(join(root, file), value);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "identity-"));
  put("package.json", JSON.stringify({ name: "rp-harness", version: "1.2.2" }));
  put("VERSION", pin.version + "\n");
  put("names.json", JSON.stringify(names));
  put(".bun-tag", "TheLiquorPriest-RPHarness-abcd123");
  put("CHANGELOG.md", '# Changelog\n\n## 1.2.2.5.01 (patch of "Stock", alpha), 1 Jan 2030\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("the installed patch inherits Stock and only the verified fields enter the host", () => {
  const result = installedIdentity(root, pin);
  expect(result).toEqual({
    version: pin.version, type: "alpha", commit, tag: pin.tag, series: "Eönwë", release: "Brithombar", build: "Stock",
  });
  expect(Object.isFrozen(result)).toBe(true);
  // The contract here belongs to a checkout. It must never pick up the fixture as its own installation.
  expect(() => buildIdentity(pin)).toThrow();
});

test("release headings, published tag forms and one-based wrap", () => {
  expect(names.builds).toHaveLength(89);
  for (const [ordinal, build] of [[1, "Bywater"], [5, "Stock"], [89, "Pickthorn"], [90, "Bywater"], [179, "Bywater"]] as const) {
    for (const type of ["alpha", "beta", "rc", "stable"] as const) {
      const version = "1.2.2." + ordinal + ".00";
      const tag = "v" + version + (type === "stable" ? "" : "-" + type);
      put("VERSION", version);
      put("CHANGELOG.md", '## ' + version + ' "' + build + '" (' + type + '), 1 Jan 2030');
      expect(installedIdentity(root, { ...pin, version, type, tag }).build).toBe(build);
      expect(() => installedIdentity(root, { ...pin, version, type, tag: tag + "-stable" })).toThrow("tag");
    }
  }
});

test("a tag target must agree past the abbreviated install marker", () => {
  for (const change of [
    { tagCommit: commit.slice(0, 39) + "0" }, { commit: "abcd123", tagCommit: "abcd123" },
    { tag: "v1.2.2.5.00-alpha" }, { type: "beta" }, { tag: "v1.2.2.5.01" },
    { version: "1.2.2.5.02" }, { tag: "v1.2.2.5.01-beta" },
  ] as const) expect(() => installedIdentity(root, { ...pin, ...change })).toThrow();
  put(".bun-tag", "TheLiquorPriest-RPHarness-1234567");
  expect(() => installedIdentity(root, pin)).toThrow(".bun-tag");
});

test("missing inputs and malformed or inconsistent release metadata fail closed", () => {
  for (const file of ["package.json", "VERSION", "names.json", "CHANGELOG.md", ".bun-tag"]) {
    const path = join(root, file);
    const bytes = readFileSync(path);
    rmSync(path);
    expect(() => installedIdentity(root, pin)).toThrow();
    writeFileSync(path, bytes);
  }
  for (const change of [{ series: {} }, { releases: {} }, { builds: [] }, { builds: [" "] }, { builds: "Stock" }]) {
    put("names.json", JSON.stringify({ ...names, ...change }));
    expect(() => installedIdentity(root, pin)).toThrow("names.json");
  }
  put("names.json", JSON.stringify(names));
  put("package.json", JSON.stringify({ name: "rp-harness", version: "1.2.1" }));
  expect(() => installedIdentity(root, pin)).toThrow("package.json");
});

test("cut checks reject invalid versions and stale, duplicate or misnamed headings", () => {
  const heading = '## 1.2.2.5.01 "Stock" (alpha), 1 Jan 2030';
  for (const text of ["", heading.replace("Stock", "Bywater"), heading.replace("01", "02"),
    heading.replace("alpha", "beta"), heading + "\n" + heading, "## older\n" + heading]) {
    put("CHANGELOG.md", text);
    expect(() => metadata(root, pin.version, pin.type)).toThrow("CHANGELOG.md");
  }
  for (const version of ["1.2.2.0.00", "1.2.2.05.01", "1.2.2.5.1", "1.2.2.5.01-alpha", "1.2.2.5.010"]) {
    put("VERSION", version);
    expect(() => metadata(root, version, pin.type)).toThrow("VERSION");
  }
});
