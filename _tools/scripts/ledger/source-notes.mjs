// HOW A NOTE IS KNOWN BY ITS OPENING, READ FROM THE CODE THAT WRITES IT.
//
// Every note the sandbox puts in front of a model opens with a fixed sentence some string literal in its source spells.
// The ledger never copies those sentences: it names the file and a few words of the literal (catalog.mjs), finds the
// literal here, and turns the line of it holding those words into a pattern, each `${…}` a wildcard. Reword a note and
// the ledger reads the new wording; rename or drop one and its words are gone, which the report says (`missing`), and
// the notes it wrote fall to "unclassified" instead of vanishing from the count.

// Just enough of a JavaScript/TypeScript lexer to find string literals: comments skipped, quoted and template strings
// read with their escapes, `${…}` read to its matching brace, and a `/` read as a regex literal after the tokens that
// cannot end an expression (the usual rule; `return /re/` is read as division, which no note's file needs).
const REGEX_AFTER = /[(,=:[!&|?{};+\-*%<>~^]/u;

const braceDelta = (c) => (c === "{" ? 1 : c === "}" ? -1 : 0);

const ESCAPES = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };

// The lexer's state, threaded through the readers below: the source, where it is, the last token character before
// it (to tell a regex's `/` from a division), and the literals read so far.
const lexerOf = (source) => ({ source, n: source.length, i: 0, prev: "", literals: [] });

const escaped = (lx) => {
    const next = lx.source[lx.i + 1] ?? "";
    lx.i += 2;
    return next === "\n" ? "" : (ESCAPES[next] ?? next);
};

const quoted = (lx, quote) => {
    let text = "";
    lx.i += 1;
    while (lx.i < lx.n && lx.source[lx.i] !== quote && lx.source[lx.i] !== "\n") {
        if (lx.source[lx.i] === "\\") {
            text += escaped(lx);
        } else {
            text += lx.source[lx.i];
            lx.i += 1;
        }
    }
    lx.i += 1;
    return [{ text }];
};

const template = (lx) => {
    const parts = [];
    let text = "";
    lx.i += 1;
    while (lx.i < lx.n && lx.source[lx.i] !== "`") {
        if (lx.source[lx.i] === "\\") {
            text += escaped(lx);
        } else if (lx.source[lx.i] === "$" && lx.source[lx.i + 1] === "{") {
            parts.push({ text });
            text = "";
            lx.i += 2;
            const from = lx.i;
            scan(lx, true);
            parts.push({ expr: lx.source.slice(from, lx.i).trim() });
            lx.i += 1;
        } else {
            text += lx.source[lx.i];
            lx.i += 1;
        }
    }
    lx.i += 1;
    parts.push({ text });
    return parts.filter((part) => part.expr !== undefined || part.text !== "");
};

const skipRegex = (lx) => {
    lx.i += 1;
    let inClass = false;
    while (lx.i < lx.n && lx.source[lx.i] !== "\n" && (inClass || lx.source[lx.i] !== "/")) {
        if (lx.source[lx.i] === "\\") {
            lx.i += 1;
        } else if (lx.source[lx.i] === "[") {
            inClass = true;
        } else if (lx.source[lx.i] === "]") {
            inClass = false;
        }
        lx.i += 1;
    }
    lx.i += 1;
    while (/[a-z]/iu.test(lx.source[lx.i] ?? "")) {
        lx.i += 1;
    }
};

const comment = (lx) => {
    const { source, i } = lx;
    if (source[i] !== "/" || (source[i + 1] !== "/" && source[i + 1] !== "*")) {
        return false;
    }
    const block = source[i + 1] === "*";
    const end = source.indexOf(block ? "*/" : "\n", i + 2);
    lx.i = end === -1 ? lx.n : end + (block ? 2 : 0);
    return true;
};

const stringLiteral = (lx) => {
    const c = lx.source[lx.i];
    if (c !== '"' && c !== "'" && c !== "`") {
        return false;
    }
    const start = lx.i;
    const parts = c === "`" ? template(lx) : quoted(lx, c);
    lx.literals.push({ start, end: lx.i, parts });
    lx.prev = "a";
    return true;
};

const regexLiteral = (lx) => {
    if (lx.source[lx.i] !== "/" || (lx.prev !== "" && !REGEX_AFTER.test(lx.prev))) {
        return false;
    }
    skipRegex(lx);
    lx.prev = "a";
    return true;
};

// Reads until the end, or inside a `${…}` until its unmatched closing brace (left at `lx.i`).
const scan = (lx, inExpression) => {
    let depth = 0;
    while (lx.i < lx.n) {
        if (comment(lx) || stringLiteral(lx) || regexLiteral(lx)) {
            continue;
        }
        const c = lx.source[lx.i];
        const delta = inExpression ? braceDelta(c) : 0;
        if (delta < 0 && depth === 0) {
            return;
        }
        depth += delta;
        if (!/\s/u.test(c)) {
            lx.prev = c;
        }
        lx.i += 1;
    }
};

/** Every string literal in `source`: `{ start, end, parts }`, each part `{ text }` or `{ expr }` (a template's `${…}`). */
export const literalsOf = (source) => {
    const lx = lexerOf(source);
    scan(lx, false);
    return lx.literals;
};

// `const NAME = "text"`: a template's `${NAME}` reads as that text, so an opening spelled through a constant (the meter
// line's `${PREFIX}`) is still found by its words.
const constantsOf = (source, literals) => {
    const constants = new Map();
    for (const literal of literals) {
        if (literal.parts.some((part) => part.expr !== undefined)) {
            continue;
        }
        const before = source.slice(Math.max(0, literal.start - 120), literal.start);
        const named = /(?:^|\s)const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]*)?=\s*$/u.exec(before);
        if (named !== null && !constants.has(named[1])) {
            constants.set(named[1], literal.parts.map((part) => part.text).join(""));
        }
    }
    return constants;
};

// The name a `${…}` is captured under: the last identifier of a plain member chain (`rule.label` → label), none for an
// expression that computes something.
const groupOf = (expr) => (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/u.test(expr) ? expr.split(".").at(-1) : undefined);

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

// A literal's parts with known constants and the catalog's bindings written in as text.
const resolved = (parts, constants, bind) =>
    parts.map((part) => {
        if (part.expr === undefined) {
            return part;
        }
        const name = groupOf(part.expr);
        if (name !== undefined && bind[name] !== undefined) {
            return { text: bind[name] };
        }
        if (constants.has(part.expr)) {
            return { text: constants.get(part.expr) };
        }
        return part;
    });

// The line around `at` in a literal's rendering, from its start to the end of the sentence holding the anchor: enough to
// know the note by and to capture what it names, and no more of the wording than that, which a later edit is likelier
// to touch.
const sentenceAround = (rendered, at, anchor) => {
    const start = rendered.lastIndexOf("\n", at) + 1;
    const sentence = /[.:](?=[ \n\u0001]|$)|\n/gu;
    sentence.lastIndex = at + anchor.length;
    const stop = sentence.exec(rendered);
    return { start, end: stop === null ? rendered.length : stop[0] === "\n" ? stop.index : stop.index + 1 };
};

// The pattern for the stretch [start, end) of a literal's parts: its text escaped, each `${…}` a lazy wildcard, the
// first of each plain name captured under it.
const patternOf = (parts, { start, end }) => {
    let pattern = "";
    let offset = 0;
    const named = new Set();
    for (const part of parts) {
        const length = part.text?.length ?? 1;
        const from = Math.max(offset, start);
        const to = Math.min(offset + length, end);
        offset += length;
        if (from >= to) {
            continue;
        }
        if (part.text !== undefined) {
            pattern += escapeRegExp(part.text.slice(from - offset + length, to - offset + length));
            continue;
        }
        const name = groupOf(part.expr);
        pattern += name !== undefined && !named.has(name) ? `(?<${name}>[^\\n]*?)` : "[^\\n]*?";
        named.add(name);
    }
    return pattern;
};

/**
 * The pattern source of the line of a literal in `source` that holds `anchor` (plain words, matched against the literal
 * with its known constants written in), or undefined when no literal holds it. `bind` pins a `${name}` to one value, for
 * a template two notes share (`${language} diagnostics for …`).
 */
export const openingOf = (source, anchor, bind = {}) => {
    const literals = literalsOf(source);
    const constants = constantsOf(source, literals);
    for (const literal of literals) {
        const parts = resolved(literal.parts, constants, bind);
        // One character per wildcard, so positions in `rendered` map back to parts.
        const rendered = parts.map((part) => part.text ?? "\u0001").join("");
        const at = rendered.indexOf(anchor);
        if (at !== -1) {
            return patternOf(parts, sentenceAround(rendered, at, anchor));
        }
    }
    return undefined;
};
