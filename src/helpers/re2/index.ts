// CONTRACT §5.3. Pi has no linear regex or bounded GetSubstitution primitive.
// Drive WrappedRE2 directly. Its JS replace loop neither advances empty matches
// nor bounds expansion, and uses code-point indices as UTF-16 string offsets.
import { digit, LinearRegexError, translate, type LinearRegexErrorCode } from "./pattern.ts";
import { compile, scan, type Program } from "./runtime.ts";
import { WasmMemoryError, type Match } from "./embind.ts";

export { LinearRegexError, type LinearRegexErrorCode } from "./pattern.ts";
export { initLinearRegexWasm, type InitLinearRegexWasmOptions } from "./runtime.ts";

export type LinearRegexCompileResult =
  | { readonly ok: true; readonly compiled: CompiledLinearRegex }
  | { readonly ok: false; readonly errorCode: LinearRegexErrorCode; readonly message: string };

export interface LinearRegexMatch extends Array<string | undefined> {
  readonly index: number;
  readonly input: string;
  readonly groups?: Readonly<Record<string, string | undefined>>;
}

export interface CompiledLinearRegex {
  readonly pattern: string;
  readonly flags: string;
  readonly global: boolean;
  readonly ignoreCase: boolean;
  readonly multiline: boolean;
  readonly dotAll: boolean;
  readonly sticky: boolean;
  /** RE2 always operates on Unicode scalars, even without an explicit u. */
  readonly unicode: boolean;
  readonly groupCount: number;
  readonly namedGroups: Readonly<Record<string, number>>;
  /** Stateless first match, with a UTF-16 index. */
  exec(input: string): LinearRegexMatch | null;
  test(input: string): boolean;
}

export interface ReplaceLinearRegexOptions {
  readonly maxOutputBytes?: number;
  readonly cumulativeOutputBytes?: number;
}

export interface ReplaceLinearRegexResult {
  readonly output: string;
  readonly matchCount: number;
  readonly truncatedByCap: boolean;
  /** UTF-8 length of output, excluding any previously consumed budget. */
  readonly outputBytes: number;
}

const programs = new WeakMap<CompiledLinearRegex, Program>();

export function compileLinearRegex(pattern: string, flags = "", replacementTemplate?: string): LinearRegexCompileResult {
  try {
    if (replacementTemplate !== undefined) parseTemplate(replacementTemplate);
    const program = translate(pattern, flags);
    const error = compile(program);
    if (error !== undefined) {
      const unsupported = error.startsWith("invalid perl operator");
      return { ok: false, errorCode: unsupported ? "unsupported_pcre_syntax" : "invalid_pattern", message: error };
    }
    const { ignoreCase, multiline, dotAll, groupCount, namedGroups } = program;
    const compiled: CompiledLinearRegex = Object.freeze({
      pattern, flags, global: flags.includes("g"), ignoreCase, multiline, dotAll,
      sticky: flags.includes("y"), unicode: true, groupCount, namedGroups,
      exec(input: string) {
        let result: LinearRegexMatch | null = null;
        matches(input, byteLength(input), compiled, true, (match, index) => {
          const names = Object.entries(namedGroups);
          const groups: Record<string, string | undefined> = Object.create(null);
          for (const [name, position] of names) groups[name] = match.groups[position - 1];
          const whole = input.slice(index, index + match.match.length);
          result = Object.assign([whole, ...match.groups], { index, input, groups: names.length ? groups : undefined });
          return false;
        });
        return result;
      },
      test(input: string) {
        let found = false;
        matches(input, byteLength(input), compiled, false, () => {
          found = true;
          return false;
        });
        return found;
      },
    });
    programs.set(compiled, program);
    return { ok: true, compiled };
  } catch (error) {
    if (error instanceof WasmMemoryError) return { ok: false, errorCode: "invalid_pattern", message: error.message };
    if (!(error instanceof LinearRegexError)) throw error;
    return { ok: false, errorCode: error.errorCode, message: error.message };
  }
}

function width(point: number) {
  return point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
}

function byteLength(text: string, start = 0, end = text.length) {
  let count = 0;
  for (let i = start; i < end; i++) {
    const point = text.codePointAt(i)!;
    count += width(point);
    if (point > 0xffff) i++;
  }
  return count;
}

// Move both cursors forward. Each skipped scalar and matched span is visited
// once, without a prefix rescan or an array of offsets the size of the input.
function matches(input: string, bytes: number, compiled: CompiledLinearRegex, captures: boolean,
  visit: (match: Match, index: number) => boolean) {
  const program = programs.get(compiled);
  if (!program) throw new TypeError("Expected a compiled linear regular expression");
  scan(program, input, bytes, captures, next => {
    let cursor = 0;
    let offset = 0;
    function advance() {
      const point = input.codePointAt(cursor)!;
      cursor += point > 0xffff ? 2 : 1;
      offset += width(point);
    }
    while (cursor <= input.length) {
      const match = next(offset);
      if (match.index < 0 || (compiled.sticky && match.index !== 0)) break;
      for (let i = 0; i < match.index; i++) advance();
      if (!visit(match, cursor) || !compiled.global) break;
      if (match.match.length) {
        offset += byteLength(match.match);
        cursor += match.match.length;
      } else if (cursor === input.length) break;
      else advance();
    }
  });
}

type Op = number | { start: number; end: number };
const tokenError = "unsupported_replacement_token";

// Literal runs refer to the source template so even a single huge run can be
// rejected before copying it. Number zero denotes the complete match.
function parseTemplate(template: string, compiled?: CompiledLinearRegex): Op[] {
  const ops: Op[] = [];
  const names = compiled && Object.keys(compiled.namedGroups).length ? compiled.namedGroups : undefined;
  let start = 0;
  let noClosingBracket = false;
  for (let i = 0; i < template.length; i++) {
    if (template[i] !== "$") continue;
    const ch = template[i + 1];
    if (ch === "$") {
      if (compiled && i >= start) {
        ops.push({ start, end: i + 1 });
        start = i + 2;
      }
      i++;
      continue;
    }
    if (ch === "`" || ch === "'") {
      throw new LinearRegexError(tokenError, "Unsupported replacement token: $" + ch);
    }
    // Still reject forbidden tokens inside a malformed capture name.
    if (!compiled || i < start) continue;
    let group: number | undefined;
    let end = i + 2;
    if (ch === "&") group = 0;
    else if (digit(ch)) {
      const first = Number(ch);
      const both = digit(template[end]) ? first * 10 + Number(template[end]) : 0;
      if (both && both <= compiled.groupCount) {
        group = both;
        end++;
      } else if (first && first <= compiled.groupCount) group = first;
      else continue;
    } else if (ch === "<" && names && !noClosingBracket) {
      const close = template.indexOf(">", end);
      if (close < 0) {
        noClosingBracket = true;
        continue;
      }
      group = names[template.slice(end, close)];
      end = close + 1;
    } else continue;
    if (start < i) ops.push({ start, end: i });
    if (group !== undefined) ops.push(group);
    start = end;
  }
  if (compiled && start < template.length) ops.push({ start, end: template.length });
  return ops;
}

export function validateReplacementTemplate(template: string):
  | { ok: true }
  | { ok: false; errorCode: "unsupported_replacement_token"; message: string } {
  try {
    parseTemplate(template);
    return { ok: true };
  } catch (error) {
    if (!(error instanceof LinearRegexError)) throw error;
    return { ok: false, errorCode: tokenError, message: error.message };
  }
}

export function replaceLinearRegex(input: string, compiled: CompiledLinearRegex, replacementTemplate: string,
  options: ReplaceLinearRegexOptions = {}): ReplaceLinearRegexResult {
  const ops = parseTemplate(replacementTemplate, compiled);
  const inputBytes = byteLength(input);
  const cap = options.maxOutputBytes ?? Math.min(4 * inputBytes + 65_536, 1_048_576);
  const prior = options.cumulativeOutputBytes ?? 0;
  const remaining = cap - prior;
  let outputBytes = 0;
  let matchCount = 0;
  let cursor = 0;
  let truncated = !(remaining >= 0 && prior >= 0);
  const chunks: string[] = [];
  let endsHigh = false;
  function append(text: string, start = 0, end = text.length) {
    if (end === start) return true;
    const available = remaining - outputBytes;
    if (end - start > available) return false;
    // Joining two lone surrogate halves changes six UTF-8 bytes into four.
    const joinsPair = endsHigh && (text.charCodeAt(start) & 0xfc00) === 0xdc00;
    const size = byteLength(text, start, end) - (joinsPair ? 2 : 0);
    if (size > available) return false;
    outputBytes += size;
    endsHigh = (text.charCodeAt(end - 1) & 0xfc00) === 0xd800;
    chunks.push(text.slice(start, end));
    return true;
  }
  try {
    const captures = ops.some(op => typeof op === "number" && op > 0);
    if (!truncated) matches(input, inputBytes, compiled, captures, (match, index) => {
      matchCount++;
      if (!append(input, cursor, index)) {
        truncated = true;
        return false;
      }
      cursor = index + match.match.length;
      for (const op of ops) {
        const fits = typeof op !== "number" ? append(replacementTemplate, op.start, op.end)
          : op === 0 ? append(input, index, cursor) : append(match.groups[op - 1] ?? "");
        if (!fits) {
          truncated = true;
          return false;
        }
      }
      return true;
    });
  } catch (error) {
    // The binary's fixed heap can run out while materializing a capture,
    // before we can check its byte length. Never return a partial edit.
    if (!(error instanceof WasmMemoryError)) throw error;
    truncated = true;
  }
  if (truncated || !append(input, cursor)) {
    return { output: input, matchCount, truncatedByCap: true, outputBytes: inputBytes };
  }
  return { output: chunks.join(""), matchCount, truncatedByCap: false, outputBytes };
}
