// CONTRACT §§1.3, 5.3. Black-box verification of linear-time re2-wasm compilation,
// ECMA-262 substitution tokens, PCRE rejection, OOM expansion ceiling, and browser purity.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { build as esbuild } from "esbuild";
import {
  compileLinearRegex,
  initLinearRegexWasm,
  LinearRegexError,
  replaceLinearRegex,
  validateReplacementTemplate,
} from "../../src/helpers/index.ts";

test("ECMA-262 substitutions handle $$, $&, $1..$99 longest-first, $<name>, Unicode, and empty matches", () => {
  const c1 = compileLinearRegex("(?<word>[a-z]+)-(\\d+)", "g");
  assert.equal(c1.ok, true);
  if (!c1.ok) return;
  const r1 = replaceLinearRegex("item-42 and box-7", c1.compiled, "$$[$& -> $<word>:$2]");
  assert.equal(r1.truncatedByCap, false);
  assert.equal(r1.matchCount, 2);
  assert.equal(r1.output, "$[item-42 -> item:42] and $[box-7 -> box:7]");

  // Disambiguate $10: 10 capture groups -> group 10; 2 capture groups -> group 1 + literal "0".
  const ten = compileLinearRegex("(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)", "g");
  assert.equal(ten.ok, true);
  if (!ten.ok) return;
  assert.equal(replaceLinearRegex("abcdefghij", ten.compiled, "$10-$1").output, "j-a");

  const two = compileLinearRegex("(a)(b)", "g");
  assert.equal(two.ok, true);
  if (!two.ok) return;
  assert.equal(replaceLinearRegex("ab", two.compiled, "$10-$2").output, "a0-b");

  // Escaped $$` and $$' are literal and allowed.
  assert.equal(replaceLinearRegex("ab", two.compiled, "$$`$$'$1").output, "$`$'a");

  // Astral Unicode surrogate pairs and zero-length global matches advance cleanly without looping.
  const emoji = compileLinearRegex("😀(\\w+)", "g");
  assert.equal(emoji.ok, true);
  if (!emoji.ok) return;
  assert.equal(replaceLinearRegex("hi 😀world!", emoji.compiled, "[$1]").output, "hi [world]!");
  const empty = compileLinearRegex("a*", "g");
  assert.equal(empty.ok, true);
  if (!empty.ok) return;
  const emptyRes = replaceLinearRegex("bb", empty.compiled, "X");
  assert.equal(emptyRes.output, "XbXbX");
  assert.equal(emptyRes.matchCount, 3);
});

test("rejects quadratic replacement tokens, PCRE lookarounds/backreferences, and invalid patterns/flags", () => {
  for (const badTemplate of ["$`", "$'", "prefix $` suffix", "a$'b"]) {
    const v = validateReplacementTemplate(badTemplate);
    assert.equal(v.ok, false);
    if (!v.ok) assert.equal(v.errorCode, "unsupported_replacement_token");

    const c = compileLinearRegex("foo", "g", badTemplate);
    assert.equal(c.ok, false);
    if (!c.ok) assert.equal(c.errorCode, "unsupported_replacement_token");
  }
  const ok = compileLinearRegex("foo", "g");
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.throws(
      () => replaceLinearRegex("foo", ok.compiled, "$'"),
      err => err instanceof LinearRegexError && err.errorCode === "unsupported_replacement_token",
    );
    assert.throws(
      () => replaceLinearRegex("foo", ok.compiled, "$`"),
      err => err instanceof LinearRegexError && err.errorCode === "unsupported_replacement_token",
    );
  }

  for (const pcre of ["(?=foo)", "(?!bar)", "(?<=a)b", "(?<!a)b", "(a)\\1", "(?<x>a)\\k<x>", "(?>a+)", "a++"]) {
    const res = compileLinearRegex(pcre, "g");
    assert.equal(res.ok, false, pcre);
    if (!res.ok) assert.equal(res.errorCode, "unsupported_pcre_syntax", pcre);
  }

  const badPat = compileLinearRegex("(unclosed", "g");
  assert.equal(badPat.ok, false);
  if (!badPat.ok) assert.equal(badPat.errorCode, "invalid_pattern");

  for (const flags of ["z", "gg", "giix"]) {
    const badFlags = compileLinearRegex("abc", flags);
    assert.equal(badFlags.ok, false, flags);
    if (!badFlags.ok) assert.equal(badFlags.errorCode, "invalid_flags", flags);
  }
});

test("pathological (a+)+$ completes in linear time (<25ms on 50,000 non-matching chars) and OOM bomb halts at cap", () => {
  const evil = compileLinearRegex("(a+)+$", "");
  assert.equal(evil.ok, true);
  if (!evil.ok) return;
  const input = "a".repeat(50_000) + "!";
  const t0 = performance.now();
  const matched = evil.compiled.test(input);
  const elapsedMs = performance.now() - t0;
  assert.equal(matched, false);
  assert.ok(elapsedMs < 25, `expected linear < 25 ms on 50k input, took ${elapsedMs.toFixed(2)} ms`);

  // Runaway $&$&$&$& amplification bomb halts immediately at maxOutputBytes with truncatedByCap: true.
  const all = compileLinearRegex(".+", "gs");
  assert.equal(all.ok, true);
  if (!all.ok) return;
  const seed = "x".repeat(4096);
  const bomb = replaceLinearRegex(seed, all.compiled, "$&".repeat(16), { maxOutputBytes: 16_384 });
  assert.equal(bomb.truncatedByCap, true);
  assert.equal(bomb.output, seed);

  // Cumulative budget tracking across chained replacements.
  const word = compileLinearRegex("a", "g");
  assert.equal(word.ok, true);
  if (!word.ok) return;
  const step1 = replaceLinearRegex("aaaa", word.compiled, "bbbb", { maxOutputBytes: 24 });
  assert.equal(step1.truncatedByCap, false);
  assert.equal(step1.outputBytes, 16);
  const step2 = replaceLinearRegex("aaaa", word.compiled, "cccc", {
    maxOutputBytes: 24,
    cumulativeOutputBytes: step1.outputBytes,
  });
  assert.equal(step2.truncatedByCap, true);
  assert.equal(step2.output, "aaaa");
});

test("rp-harness/helpers bundles cleanly for browser with zero node:/bun: static imports and supports wasmBinary init", async () => {
  const root = resolve(import.meta.dirname, "../..");
  const bundled = await esbuild({
    entryPoints: [resolve(root, "src/helpers/index.ts")],
    bundle: true,
    platform: "browser",
    format: "esm",
    write: false,
  });
  const code = bundled.outputFiles[0].text;
  assert.ok(code.length > 0);
  assert.doesNotMatch(code, /^\s*import\b[^\n]*["'](?:node|bun):/m);

  const re2Bundled = await esbuild({
    entryPoints: [resolve(root, "src/helpers/re2/index.ts")],
    bundle: true,
    platform: "browser",
    format: "esm",
    write: false,
  });
  assert.doesNotMatch(re2Bundled.outputFiles[0].text, /\b(?:from|import|require)\s*\(?\s*["'](?:node|bun):/);

  const wasmBytes = readFileSync(resolve(root, "dist/ui/re2.wasm"));
  await initLinearRegexWasm({ wasmBinary: wasmBytes });
  const c = compileLinearRegex("hello", "i");
  assert.equal(c.ok, true);
  if (c.ok) assert.equal(c.compiled.test("HELLO"), true);
});
