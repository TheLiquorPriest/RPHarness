export class LinearRegexError extends Error {
    code;
    errorCode;
    constructor(code, message) {
        super(message);
        this.name = "LinearRegexError";
        this.code = this.errorCode = code;
    }
}
function invalid(message) {
    throw new LinearRegexError("invalid_pattern", message);
}
function unsupported(token) {
    throw new LinearRegexError("unsupported_pcre_syntax", "Unsupported regular expression syntax: " + token);
}
export function digit(char) {
    return char >= "0" && char <= "9";
}
function hexCode(source, start) {
    const digits = source.slice(start, start + 4);
    if (digits.length !== 4)
        invalid("Incomplete Unicode escape");
    for (const ch of digits) {
        if (!"0123456789abcdefABCDEF".includes(ch))
            invalid("Invalid Unicode escape");
    }
    return Number.parseInt(digits, 16);
}
export function translate(pattern, flags) {
    const used = new Set();
    for (const flag of flags) {
        if (!"gimsuy".includes(flag) || used.has(flag)) {
            throw new LinearRegexError("invalid_flags", "Invalid or repeated flag: " + flag);
        }
        used.add(flag);
    }
    const namedGroups = Object.create(null);
    let groupCount = 0;
    let inClass = false;
    const out = [];
    if (used.has("m"))
        out.push("(?m)");
    for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];
        const next = pattern[i + 1];
        if (ch === "\\") {
            if (!next)
                invalid("Trailing backslash");
            if (!inClass && ((digit(next) && next !== "0") || next === "k" || next === "g" ||
                "KRGXZ".includes(next))) {
                unsupported(pattern.slice(i, i + 2));
            }
            // A single byte can split a scalar and invalidate every later offset.
            if (next === "C")
                invalid("RE2 byte matches are not Unicode character matches");
            if (inClass && next === "b")
                out.push("\\x08");
            else if (inClass && next === "k" && !used.has("u"))
                out.push(next);
            else if (inClass && digit(next) && !used.has("u")) {
                // Legacy class escapes are character codes, never backreferences.
                let value = next;
                const max = next <= "3" ? 3 : 2;
                while (value.length < max && "01234567".includes(pattern[i + 2])) {
                    value += pattern[i + 2];
                    i++;
                }
                out.push(next > "7" ? value : "\\x{" + Number.parseInt(value, 8).toString(16) + "}");
            }
            else if ((next === "u" || next === "x") && pattern[i + 2] === "{") {
                const end = pattern.indexOf("}", i + 3);
                if (end <= i + 3)
                    invalid("Invalid Unicode escape");
                out.push("\\x", pattern.slice(i + 2, end + 1));
                i = end;
                continue;
            }
            else if (next === "u") {
                let point = hexCode(pattern, i + 2);
                i += 4;
                if (point >= 0xd800 && point <= 0xdbff && pattern.startsWith("\\u", i + 2) && pattern[i + 4] !== "{") {
                    const low = hexCode(pattern, i + 4);
                    if (low >= 0xdc00 && low <= 0xdfff) {
                        point = 0x10000 + (point - 0xd800) * 1024 + low - 0xdc00;
                        i += 6;
                    }
                }
                out.push("\\x{" + point.toString(16) + "}");
            }
            else if (next === "c") {
                const control = pattern[i + 2]?.toUpperCase().charCodeAt(0) - 64;
                if (!(control >= 1 && control <= 26))
                    invalid("Invalid control character");
                out.push("\\x{" + control.toString(16) + "}");
                i++;
            }
            else if (!inClass && next === "Q") {
                const end = pattern.indexOf("\\E", i + 2);
                const after = end < 0 ? pattern.length : end + 2;
                out.push(pattern.slice(i, after));
                i = after - 1;
                continue;
            }
            else {
                out.push(ch, next);
            }
            i++;
            continue;
        }
        if (inClass) {
            if (ch === "]")
                inClass = false;
        }
        else if (ch === "[") {
            if (pattern.startsWith("[^]", i) || next === "]") {
                out.push(next === "]" ? "[^\\x{0}-\\x{10ffff}]" : "(?s:.)");
                i += next === "]" ? 1 : 2;
                continue;
            }
            inClass = true;
        }
        else if (ch === "(") {
            if (next !== "?")
                groupCount++;
            else {
                const op = pattern[i + 2];
                if (op === "=" || op === "!" || op === ">" || op === "(" || op === "R" || digit(op) ||
                    pattern.startsWith("(?<=", i) || pattern.startsWith("(?<!", i)) {
                    unsupported(pattern.slice(i, i + 3));
                }
                if (op === "<" || pattern.startsWith("(?P<", i)) {
                    const start = i + (op === "<" ? 3 : 4);
                    const end = pattern.indexOf(">", start);
                    if (end <= start)
                        invalid("Invalid capture group name");
                    const name = pattern.slice(start, end);
                    if (digit(name[0]) || Object.hasOwn(namedGroups, name))
                        invalid("Invalid or duplicate capture group name");
                    namedGroups[name] = ++groupCount;
                    out.push("(?P<", name, ">");
                    i = end;
                    continue;
                }
            }
        }
        else if (next === "+" && "*+?".includes(ch)) {
            unsupported(ch + next);
        }
        else if (ch === "{" && digit(next)) {
            let j = i + 2;
            while (digit(pattern[j]))
                j++;
            if (pattern[j] === ",") {
                j++;
                while (digit(pattern[j]))
                    j++;
            }
            if (pattern[j] === "}" && pattern[j + 1] === "+")
                unsupported("}+");
        }
        out.push(ch);
    }
    return {
        groupCount, namedGroups: Object.freeze(namedGroups),
        source: out.join("") || "(?:)", ignoreCase: used.has("i"), multiline: used.has("m"), dotAll: used.has("s"),
    };
}
//# sourceMappingURL=pattern.js.map