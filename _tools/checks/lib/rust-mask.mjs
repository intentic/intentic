// A Rust file's code with its prose blanked: comments (nested block comments too) and the insides of string, raw string,
// byte string and char literals, each character a space and every newline kept, so a line is still its line and a brace
// inside `"{}"` or `'{'` counts for nothing. The Rust counterpart of code-mask.mjs, read without a parser for the same
// reason: checks run before anything is built. A `'` that does not close one character later is a lifetime and stays.

const blanked = (text) => text.replace(/[^\n]/gu, " ");

// Each reader answers the literal or comment that opens at `at` as `{ from, to, next }` (blank `from..to`, carry on at
// `next`), or undefined when none opens there.
const lineComment = (text, at) => {
    if (!text.startsWith("//", at)) {
        return undefined;
    }
    const end = text.indexOf("\n", at);
    const to = end === -1 ? text.length : end;
    return { from: at, to, next: to };
};

const blockComment = (text, at) => {
    if (!text.startsWith("/*", at)) {
        return undefined;
    }
    let depth = 1;
    let to = at + 2;
    while (to < text.length && depth > 0) {
        const step = text.startsWith("/*", to) ? 1 : text.startsWith("*/", to) ? -1 : 0;
        depth += step;
        to += step === 0 ? 1 : 2;
    }
    return { from: at, to, next: to };
};

const RAW_OPEN = /^b?r(#*)"/u;

const rawString = (text, at) => {
    const open = at > 0 && /\w/u.test(text[at - 1]) ? null : RAW_OPEN.exec(text.slice(at, at + 64));
    if (open === null) {
        return undefined;
    }
    const from = at + open[0].length;
    const close = text.indexOf(`"${open[1]}`, from);
    return close === -1 ? { from, to: text.length, next: text.length } : { from, to: close, next: close + 1 + open[1].length };
};

const string = (text, at) => {
    if (text[at] !== '"') {
        return undefined;
    }
    let to = at + 1;
    while (to < text.length && text[to] !== '"') {
        to += text[to] === "\\" ? 2 : 1;
    }
    return { from: at + 1, to, next: to + 1 };
};

const CHAR = /^'(?:\\(?:u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|.)|[^\\'\n])'/u;

const char = (text, at) => {
    const found = text[at] === "'" ? CHAR.exec(text.slice(at, at + 12)) : null;
    return found === null ? undefined : { from: at + 1, to: at + found[0].length - 1, next: at + found[0].length };
};

const READERS = [lineComment, blockComment, rawString, string, char];
// The characters any of them can open on; every other one is code.
const OPENERS = new Set(["/", '"', "'", "r", "b"]);

/** `text` with its comments and the insides of its literals blanked, offsets and lines unchanged. */
export const maskedRust = (text) => {
    const parts = [];
    let kept = 0;
    let at = 0;
    while (at < text.length) {
        const found = OPENERS.has(text[at]) ? READERS.reduce((answer, read) => answer ?? read(text, at), undefined) : undefined;
        if (found === undefined) {
            at += 1;
            continue;
        }
        parts.push(text.slice(kept, found.from), blanked(text.slice(found.from, found.to)));
        kept = Math.min(found.to, text.length);
        at = found.next;
    }
    parts.push(text.slice(kept));
    return parts.join("");
};
