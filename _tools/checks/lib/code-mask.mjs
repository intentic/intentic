// A JavaScript or TypeScript file's code with its prose blanked: comments, and the insides of strings, regex literals and
// a template's literal text, each character a space and every newline kept, so an offset into the result is an offset
// into the file and a line is still its line. Delimiters stay (a string reads `"   "`), and a template's `${…}` stays
// code. Read without a parser, since the checks run pre-install: a `/` right after an operand (a name, a number, `)` or
// `]`) is division, and anywhere else it opens a regex literal, whose quotes are not strings. JSX text holding a quote
// can blank the rest of its line, which costs a finding on that line at worst.

// Characters that only ever continue a word ([\w$]), and the blanks between tokens, looked up by code unit.
const WORD = new Uint8Array(128);
for (const char of "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$") {
    WORD[char.charCodeAt(0)] = 1;
}
const isWord = (text, at) => WORD[text.charCodeAt(at)] === 1;
const isBlank = (char) => char === " " || char === "\n" || char === "\t" || char === "\r";
// Words after which an expression starts, so a `/` there opens a regex rather than dividing.
const BEFORE_EXPRESSION = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);

// Per UTF-16 code unit, never per code point: an emoji in a string is two units of offset, and blanks to two spaces.
const blanked = (text) => text.replace(/[^\n]/g, " ");

class Masker {
    constructor(text) {
        this.text = text;
        this.parts = [];
        // Where the part not yet pushed starts; `keep` and `blank` push up to an index and move it there.
        this.from = 0;
        this.i = 0;
        // Brace depth inside the innermost `${`, and the depths outside each open one.
        this.depth = 0;
        this.holes = [];
        this.operand = false;
    }

    keep(to) {
        const end = Math.min(to, this.text.length);
        if (end > this.from) {
            this.parts.push(this.text.slice(this.from, end));
        }
        this.from = Math.max(this.from, end);
    }

    blank(to) {
        const end = Math.min(to, this.text.length);
        if (end > this.from) {
            this.parts.push(blanked(this.text.slice(this.from, end)));
        }
        this.from = Math.max(this.from, end);
    }

    // A template's literal text from here: up to its closing backtick, or into a `${`, whose code the main loop reads.
    templateText() {
        const { text } = this;
        while (this.i < text.length) {
            const char = text[this.i];
            if (char === "\\") {
                this.i += 2;
            } else if (char === "`") {
                this.blank(this.i);
                this.i += 1;
                this.keep(this.i);
                this.operand = true;
                return;
            } else if (char === "$" && text[this.i + 1] === "{") {
                this.blank(this.i);
                this.i += 2;
                this.keep(this.i);
                this.holes.push(this.depth);
                this.depth = 0;
                this.operand = false;
                return;
            } else {
                this.i += 1;
            }
        }
        this.blank(text.length);
    }

    // A quoted string or a regex literal from its opening delimiter: the inside blanked, ending at its closer or the line.
    literal(closer, inRegex) {
        const { text } = this;
        this.i += 1;
        this.keep(this.i);
        let inClass = false;
        while (this.i < text.length && text[this.i] !== "\n" && (inClass || text[this.i] !== closer)) {
            if (text[this.i] === "\\") {
                this.i += 2;
                continue;
            }
            if (inRegex) {
                inClass = text[this.i] === "[" || (inClass && text[this.i] !== "]");
            }
            this.i += 1;
        }
        this.blank(this.i);
        if (text[this.i] === closer) {
            this.i += 1;
        }
        this.keep(this.i);
        this.operand = true;
    }

    // A comment from its `/`, answering whether one opened here.
    comment() {
        const { text } = this;
        const next = text[this.i + 1];
        if (next !== "/" && next !== "*") {
            return false;
        }
        this.keep(this.i);
        if (next === "/") {
            const newline = text.indexOf("\n", this.i);
            this.i = newline === -1 ? text.length : newline;
        } else {
            const close = text.indexOf("*/", this.i + 2);
            this.i = close === -1 ? text.length : close + 2;
        }
        this.blank(this.i);
        return true;
    }

    word() {
        const { text } = this;
        const start = this.i;
        while (this.i < text.length && isWord(text, this.i)) {
            this.i += 1;
        }
        this.operand = !BEFORE_EXPRESSION.has(text.slice(start, this.i));
    }

    // One character of code that is none of the above: a brace, a bracket, an operator.
    punctuation(char) {
        this.i += 1;
        if (char === "}" && this.depth === 0 && this.holes.length > 0) {
            this.depth = this.holes.pop();
            this.keep(this.i);
            this.templateText();
            return;
        }
        this.depth += char === "{" ? 1 : char === "}" ? -1 : 0;
        this.operand = char === ")" || char === "]";
    }

    run() {
        const { text } = this;
        while (this.i < text.length) {
            const char = text[this.i];
            if (isWord(text, this.i)) {
                this.word();
            } else if (isBlank(char)) {
                this.i += 1;
            } else if (char === "/" && this.comment()) {
                continue;
            } else if (char === "/" && !this.operand) {
                this.literal("/", true);
            } else if (char === '"' || char === "'") {
                this.literal(char, false);
            } else if (char === "`") {
                this.i += 1;
                this.keep(this.i);
                this.templateText();
            } else {
                this.punctuation(char);
            }
        }
        this.keep(text.length);
        return this.parts.join("");
    }
}

/** `text` with its comments and the insides of its literals blanked, offsets and lines unchanged. */
export const codeOf = (text) => new Masker(text).run();

/** The offset of the bracket closing the one that opens at `open` in masked `code`, or -1 when it never closes. */
export const closeOf = (code, open) => {
    const pairs = { "(": ")", "[": "]", "{": "}" };
    const wanted = [];
    for (let at = open; at < code.length; at++) {
        const char = code[at];
        if (pairs[char] !== undefined) {
            wanted.push(pairs[char]);
        } else if (char === ")" || char === "]" || char === "}") {
            wanted.pop();
            if (wanted.length === 0) {
                return at;
            }
        }
    }
    return -1;
};
