// The top-level items of a Blood or Rust file as tokens, read without a compiler: comments and spacing dropped, literals
// whole. Two texts with the same tokens are the same code. Where it cannot be sure it keeps a difference, so a mark is
// lost too often rather than kept wrongly.

const COMMENT = /\/\/[^\n]*/uy;
const RAW = /b?r(#*)"/uy;
const CHAR = /b?'(?:\\(?:u\{[0-9a-fA-F_]+\}|x[0-9a-fA-F]{2}|.)|[^\\'\n])'/uy;
const WORD = /[\p{L}\p{N}_]+/uy;

const matchAt = (pattern, text, at) => {
    pattern.lastIndex = at;
    return pattern.exec(text);
};

const blockCommentEnd = (text, at) => {
    let depth = 1;
    let to = at + 2;
    while (to < text.length && depth > 0) {
        const step = text.startsWith("/*", to) ? 1 : text.startsWith("*/", to) ? -1 : 0;
        depth += step;
        to += step === 0 ? 1 : 2;
    }
    return to;
};

// Past the string that opens at `at`. Blood puts code in one (`"${name("x")}"`), whose own strings do not end it.
const stringEnd = (text, at, holes) => {
    const quote = text.startsWith('"""', at) ? '"""' : '"';
    let to = at + quote.length;
    while (to < text.length && !text.startsWith(quote, to)) {
        if (text[to] === "\\") {
            to += 2;
        } else if (holes && text.startsWith("${", to)) {
            to = holeEnd(text, to + 2);
        } else {
            to += 1;
        }
    }
    return Math.min(to + quote.length, text.length);
};

const holeEnd = (text, at) => {
    let depth = 1;
    let to = at;
    while (to < text.length && depth > 0) {
        if (text[to] === '"') {
            to = stringEnd(text, to, true);
            continue;
        }
        depth += text[to] === "{" ? 1 : text[to] === "}" ? -1 : 0;
        to += 1;
    }
    return to;
};

// The literal that opens at `at`, as where it ends; undefined when none does.
const literalEnd = (text, at, blood) => {
    const raw = matchAt(RAW, text, at);
    if (raw !== null) {
        const close = `"${raw[1]}`;
        const end = text.indexOf(close, at + raw[0].length);
        return end === -1 ? text.length : end + close.length;
    }
    if (text[at] === '"' || (text[at] === "b" && text[at + 1] === '"')) {
        return stringEnd(text, text[at] === "b" ? at + 1 : at, blood);
    }
    const char = matchAt(CHAR, text, at);
    return char === null ? undefined : at + char[0].length;
};

// `text` as tokens: `{ text, line, column }`, `line` true where the token is the first on its line.
const tokensOf = (text, blood, kotlin = false) => {
    const tokens = [];
    let first = true;
    let lineStart = 0;
    for (let at = 0; at < text.length;) {
        const char = text[at];
        if (char === "\n") {
            first = true;
            lineStart = at + 1;
        }
        if (/\s/u.test(char)) {
            at += 1;
            continue;
        }
        const comment = matchAt(COMMENT, text, at);
        if (comment !== null) {
            at += comment[0].length;
            continue;
        }
        if ((!blood || kotlin) && text.startsWith("/*", at)) {
            at = blockCommentEnd(text, at);
            continue;
        }
        const end = literalEnd(text, at, blood) ?? at + (matchAt(WORD, text, at)?.[0].length ?? 1);
        tokens.push({ text: text.slice(at, end), line: first, column: at - lineStart });
        first = false;
        at = end;
    }
    return tokens;
};

const OPEN = new Set(["(", "[", "{"]);
const CLOSE = new Set([")", "]", "}"]);
const isWord = (text) => /^[\p{L}\p{N}_]+$/u.test(text);

const depthAfter = (depth, token) => depth + (OPEN.has(token.text) ? 1 : CLOSE.has(token.text) ? -1 : 0);

// What a Blood line in the first column starts with when it still belongs to the item above it.
const CONTINUES = new Set(["{", "needs", "fails", ...CLOSE]);
const BLOOD_ITEM = new Set(["fn", "struct", "enum", "const", "layer", "bundle", "service", "impl", "type", "test", "namespace"]);

// A Blood item starts on a line of its own in the first column; an attribute above one belongs to it.
const bloodItems = (tokens) => {
    const items = [];
    let depth = 0;
    for (const token of tokens) {
        const starts = depth === 0 && token.line && token.column === 0 && !CONTINUES.has(token.text);
        const open = items.at(-1);
        if (open === undefined || (starts && !(open[0].text === "@" && !open.some(({ text }) => BLOOD_ITEM.has(text))))) {
            items.push([]);
        }
        items.at(-1).push(token);
        depth = depthAfter(depth, token);
    }
    return items;
};

const RUST_ITEM = new Set(["fn", "struct", "enum", "union", "trait", "impl", "mod", "macro_rules", "static", "type", "use", "const"]);
const ENDS_IN_SEMICOLON = new Set(["static", "type", "use", "const"]);

// The word that says what a Rust item is; `const fn` is a function.
const rustKeyword = (item) => {
    let depth = 0;
    for (const [at, token] of item.entries()) {
        if (depth === 0 && RUST_ITEM.has(token.text) && !(token.text === "const" && ["fn", "unsafe", "extern"].includes(item[at + 1]?.text))) {
            return token.text;
        }
        depth = depthAfter(depth, token);
    }
    return undefined;
};

// A Rust item runs to the `;` or the `}` that closes it; one that holds a value, to its `;` alone.
const rustItems = (tokens) => {
    const items = [];
    let open = [];
    let depth = 0;
    for (const token of tokens) {
        open.push(token);
        depth = depthAfter(depth, token);
        if (depth === 0 && (token.text === ";" || (token.text === "}" && !ENDS_IN_SEMICOLON.has(rustKeyword(open))))) {
            items.push(open);
            open = [];
        }
    }
    return open.length > 0 ? [...items, open] : items;
};

const compact = (tokens) =>
    tokens.reduce((text, token) => (isWord(token.text) && /[\p{L}\p{N}_]$/u.test(text) ? `${text} ${token.text}` : text + token.text), "");

// The words after the one that says what the item is: `fn KeyPair.open(` is `KeyPair.open`.
const nameAfter = (item, keyword) => {
    const at = item.findIndex(({ text }) => text === keyword) + 1;
    const end = item.findIndex(({ text }, index) => index >= at && !isWord(text) && text !== ".");
    return compact(item.slice(at, end === -1 ? undefined : end));
};

const bodyOf = (item) => {
    const from = item.findIndex(({ text }) => text === "{");
    return { head: item.slice(0, from), body: item.slice(from + 1, -1) };
};

// `use a::{b, c as d}` as what each name in the file stands for.
const namesUsed = (tokens, prefix = "") => {
    const names = [];
    let path = prefix;
    let alias;
    const close = () => {
        const last = path.split("::").findLast((part) => part !== "" && part !== "self");
        if (last !== undefined && path !== prefix) {
            names.push([alias ?? last, path]);
        }
        path = prefix;
        alias = undefined;
    };
    for (let at = 0; at < tokens.length; at++) {
        const { text } = tokens[at];
        if (text === "{") {
            let depth = 1;
            const from = at + 1;
            while (depth > 0 && at + 1 < tokens.length) {
                at += 1;
                depth = depthAfter(depth, tokens[at]);
            }
            names.push(...namesUsed(tokens.slice(from, at), path));
            path = prefix;
        } else if (text === "," || text === ";") {
            close();
        } else if (text === "as") {
            alias = tokens[(at += 1)]?.text;
        } else {
            path += text;
        }
    }
    close();
    return names;
};

const isTestOnly = (item) => /#\[cfg\(test\)\]|#\[test\]/u.test(compact(item.slice(0, 40)));

const rustUnits = (tokens, imports, owner = "") =>
    rustItems(tokens).flatMap((item) => {
        const keyword = rustKeyword(item);
        if (keyword === undefined || isTestOnly(item)) {
            return [];
        }
        if (keyword === "use") {
            const at = item.findIndex(({ text }) => text === "use");
            for (const [name, path] of namesUsed(item.slice(at + 1))) {
                imports.set(name, path);
            }
            return [];
        }
        if (keyword === "mod" || keyword === "impl") {
            const { head, body } = bodyOf(item);
            const at = head.findIndex(({ text }) => text === keyword);
            // `mod name;` holds nothing itself.
            return at === -1 ? [] : rustUnits(body, imports, `${owner}${compact(head.slice(at + 1))}::`);
        }
        return [{ name: `${owner}${nameAfter(item, keyword)}`, tokens: item }];
    });

const bloodUnits = (tokens) =>
    bloodItems(tokens).flatMap((item) => {
        const keyword = item.find(({ text }) => BLOOD_ITEM.has(text))?.text;
        return keyword === undefined || keyword === "test" || keyword === "namespace" ? [] : [{ name: nameAfter(item, keyword), tokens: item }];
    });

// A comma before a closing brace or bracket is a formatter's. Before `)` it can make a tuple, so that one stays.
const trailing = (tokens, at) => tokens[at].text === "," && ["}", "]"].includes(tokens[at + 1]?.text);

// Blood ends a statement at the line, so where a line starts counts there.
const textsOf = (tokens, blood) =>
    tokens.flatMap((token, at) => {
        if (trailing(tokens, at)) {
            return [];
        }
        const breaks = blood && at > 0 && token.line && !OPEN.has(tokens[at - 1].text) && tokens[at - 1].text !== "," && !CLOSE.has(token.text);
        return breaks ? ["\n", token.text] : [token.text];
    });

/** The items of one file as `{ name, tokens }`, and what each imported name stands for. */
export const lexedUnits = (text, blood) => {
    const tokens = tokensOf(text, blood);
    const imports = new Map();
    const items = blood ? bloodUnits(tokens) : rustUnits(tokens, imports);
    return { units: items.map(({ name, tokens: own }) => ({ name, tokens: textsOf(own, blood) })), imports };
};

const afterGroup = (tokens, open) => {
    let end = open + 1;
    let depth = 1;
    while (end < tokens.length && depth > 0) {
        depth = depthAfter(depth, tokens[end++]);
    }
    return depth === 0 ? end : undefined;
};

const kotlinFunction = (tokens, start) => {
    let open = start + 1;
    while (open < tokens.length && !["(", "{", "}", "=", ";"].includes(tokens[open].text)) {
        open++;
    }
    const name = tokens[open - 1].text;
    if (open === start + 1 || tokens[open]?.text !== "(" || !isWord(name)) {
        return undefined;
    }
    let body = afterGroup(tokens, open);
    if (body === undefined) {
        return undefined;
    }
    while (body < tokens.length && !["{", "}", "=", ";"].includes(tokens[body].text) && !tokens[body].line) {
        body++;
    }
    if (tokens[body]?.text !== "{") {
        return undefined;
    }
    const end = afterGroup(tokens, body);
    return end === undefined ? undefined : { name, end };
};

// Kotlin claims name ordinary block-bodied functions. A nested local function is part of the enclosing one.
// Keep all other declarations in the file's remainder. unitsOf hashes the complete file for each method so
// changes to imports, member initializers and overloads that this small reader cannot resolve reopen it too.
export const kotlinUnits = (text) => {
    const tokens = tokensOf(text, true, true);
    const units = [];
    const scope = [];
    const rest = [];
    let owner;
    for (let i = 0; i < tokens.length; i++) {
        const word = tokens[i].text;
        const next = tokens[i + 1]?.text;
        const fn = word === "fun" && scope.every(Boolean) ? kotlinFunction(tokens, i) : undefined;
        if (fn) {
            units.push({ name: [...scope, fn.name].join("."), tokens: tokens.slice(i, fn.end).map((token) => token.text) });
            i = fn.end - 1;
            owner = undefined;
            continue;
        }
        if (["object", "class", "interface"].includes(word) && next && isWord(next)) {
            owner = next;
        }
        if (word === "{") {
            scope.push(owner);
            owner = undefined;
        }
        if (word === "}") {
            scope.pop();
        }
        rest.push(word);
    }
    if (rest.length) {
        units.push({ name: "declarations", tokens: rest });
    }
    return { units, imports: new Map() };
};
