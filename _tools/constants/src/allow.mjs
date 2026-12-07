// THE TWO WAYS TO SAY A CHECK'S FINDING IS RIGHT HERE, read the same way by every check and suite that honours them.
//
// - A SITE PRAGMA, `// allow(<check>): <reason>`, for one place in the code: on the flagged line, or anywhere in the
//   comment block directly above it. Markup spells it `<!-- allow(<check>): <reason> -->`, and a language whose comments
//   start with `#` (shell, TOML, YAML) `# allow(<check>): <reason>`. It lives on the declaration it excuses, so a rename
//   carries it and a deletion takes it away, which a list of names kept somewhere else cannot do.
// - A COMMIT TRAILER, `Allow: <check> — <reason>`, for a change: what the range adds to that check is accepted, with the
//   reason in the history. `—`, `–`, `-` or `:` may separate the two.
//
// A reason is required in both: an exception nobody can explain is a finding nobody fixed.

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

// Comment openers the pragma may follow: a line comment, a block comment or one of its continuation lines, markup's,
// JSX's `{/*`, or a `#` comment. A `#` opens a comment line only when a blank, another `#`, the line's end or the pragma
// follows it, so a class's `#private` member, a shebang, a Rust `#[attribute]` and a C `#include` stay code. A Markdown
// heading reads as a comment line, which can only carry a block up past it, never make a pragma of it.
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|<!--|\{\/\*|#(?:[\s#]|$|allow\())/;
// The last line of a markup comment that began on an earlier one.
const MARKUP_TAIL = /^(?!.*<!--).*-->\s*$/;

// A pragma's comment opener, and the closer its comment may end with, which is never its reason. A `#` opens one only
// at a word's start, as it does in a shell: `sleep 5 # allow(…)` is a comment, `this.#allow(` and `a#b` are not.
const OPENER = String.raw`(?:\/\/|\/\*|\*|<!--|(?<!\S)#+)`;
const CLOSER = String.raw`(?:\*\/\}?|-->)`;

/** The reason a pragma for `check` in `text` gives, or undefined when `text` holds none with a reason. */
export const pragmaReason = (text, check) => {
    const found = new RegExp(String.raw`${OPENER}\s*allow\(${escape(check)}\):\s*(?!${CLOSER})(\S[^\n]*?)\s*${CLOSER}?\s*$`, "m").exec(text);
    return found?.[1];
};

/**
 * The 1-based line of the pragma for `check` that excuses the site on 1-based `line` of `lines`: the line itself, or one
 * in the comment block that ends on the line above it. Undefined when none does.
 */
export const allowingLine = (lines, line, check) => {
    const says = (text) => pragmaReason(text, check) !== undefined;
    if (says(lines[line - 1] ?? "")) {
        return line;
    }
    // Inside a markup comment read upwards from its tail, every line is comment until the one that opens it.
    let inMarkup = false;
    for (let at = line - 2; at >= 0; at--) {
        const text = lines[at];
        const tail = MARKUP_TAIL.test(text);
        if (!inMarkup && !tail && !COMMENT_LINE.test(text)) {
            return undefined;
        }
        if (says(text)) {
            return at + 1;
        }
        inMarkup = tail || (inMarkup && !text.includes("<!--"));
    }
    return undefined;
};

/** Whether the site on 1-based `line` of `lines` carries a pragma for `check` (`allowingLine`). */
export const allowedAt = (lines, line, check) => allowingLine(lines, line, check) !== undefined;

// The reason runs to the line's end and its trailing blanks are trimmed after: a lazy `(\S.*?)[ \t]*$` rescans every blank
// run inside the reason.
const TRAILER = /^Allow:[ \t]*([\w./-]+?)[ \t]*(?:—|–|:|-{1,2})[ \t]*(\S.*)$/gm;

const withoutTrailingBlanks = (text) => {
    let end = text.length;
    while (end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) {
        end -= 1;
    }
    return text.slice(0, end);
};

/** Every `Allow: <check> — <reason>` line in a commit message or a trailer listing, in order. */
export const allowTrailers = (text) => [...text.matchAll(TRAILER)].map(([, check, reason]) => ({ check, reason: withoutTrailingBlanks(reason) }));
