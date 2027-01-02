// A written reply made into something to say. A coding agent's reply is markdown full of things no voice should spell
// out: fenced code, tables, file paths with line numbers, URLs, inline identifiers. Read aloud whole (`read`), each of
// those is announced or shortened; turned into a short answer (`reply`), only its opening words and its closing
// question survive (spokenFallback, used when no model is set for the `spoken-reply` job). Either way the result is cut
// into sentences, the unit a local voice speaks one at a time.

// The few words announcements need, in the languages there are voices for; any other is announced in English.
interface Phrases {
    readonly code: (lines: number) => string;
    readonly table: (rows: number) => string;
    readonly image: string;
}

const polish = (n: number, one: string, few: string, many: string): string =>
    `${n} ${n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many}`;

const PHRASES = {
    en: { code: (n) => `Code, ${n} ${n === 1 ? "line" : "lines"}.`, table: (n) => `A table of ${n} ${n === 1 ? "row" : "rows"}.`, image: "An image." },
    pl: { code: (n) => `Kod, ${polish(n, "linia", "linie", "linii")}.`, table: (n) => `Tabela, ${polish(n, "wiersz", "wiersze", "wierszy")}.`, image: "Obraz." },
    de: { code: (n) => `Code, ${n} ${n === 1 ? "Zeile" : "Zeilen"}.`, table: (n) => `Eine Tabelle mit ${n} ${n === 1 ? "Zeile" : "Zeilen"}.`, image: "Ein Bild." },
    es: { code: (n) => `Código, ${n} ${n === 1 ? "línea" : "líneas"}.`, table: (n) => `Una tabla de ${n} ${n === 1 ? "fila" : "filas"}.`, image: "Una imagen." },
    fr: { code: (n) => `Du code, ${n} ${n === 1 ? "ligne" : "lignes"}.`, table: (n) => `Un tableau de ${n} ${n === 1 ? "ligne" : "lignes"}.`, image: "Une image." },
    it: { code: (n) => `Codice, ${n} ${n === 1 ? "riga" : "righe"}.`, table: (n) => `Una tabella di ${n} ${n === 1 ? "riga" : "righe"}.`, image: "Un'immagine." },
    pt: { code: (n) => `Código, ${n} ${n === 1 ? "linha" : "linhas"}.`, table: (n) => `Uma tabela de ${n} ${n === 1 ? "linha" : "linhas"}.`, image: "Uma imagem." },
} satisfies Record<string, Phrases>;

const phrasesFor = (language: string): Phrases =>
    // SAFETY: `in` has just checked that the language is one of PHRASES' own keys.
    language in PHRASES ? PHRASES[language as keyof typeof PHRASES] : PHRASES.en;

// A path or a file reference as a person would say it: its last name, without a line number (`src/a/b.ts:12` → `b.ts`).
// It starts only where a name does: tried from every letter, a long run with no `/` after it is rescanned to its end each time.
const PATH = /(?<![\w@.-])(?:[\w@.-]+\/)+([\w@.-]+)(?::\d+(?::\d+)?)?/gu;
const URL = /\bhttps?:\/\/([^/\s)]+)[^\s)]*/gu;

// `![text](url)` (the `![` opener) or `[text](url)` to its text, as `/!\[([^\]]*)\]\([^)]*\)/gu` and
// `/\[([^\]]+)\]\([^)]*\)/gu` would replace them, by a scan: those regexes rescan to the end of the line from every
// opener that has no `]` or `)` after it. An opener whose first `]` fails takes every opener before that `]` with it,
// and with no `]` or `)` left nothing later can match either.
const linkTexts = (line: string, opener: "![" | "[", minText: number): string => {
    let out = "";
    let cursor = 0;
    let from = 0;
    for (;;) {
        const open = line.indexOf(opener, from);
        const textStart = open + opener.length;
        const close = open === -1 ? -1 : line.indexOf("]", textStart);
        if (close !== -1 && (close - textStart < minText || line[close + 1] !== "(")) {
            from = close + 1;
            continue;
        }
        const end = close === -1 ? -1 : line.indexOf(")", close + 2);
        if (end === -1) {
            return out + line.slice(cursor);
        }
        out += line.slice(cursor, open) + line.slice(textStart, close);
        cursor = end + 1;
        from = cursor;
    }
};

// Inline markdown to its words: links and images to their text, emphasis and code ticks dropped, paths and URLs said
// short, and glyphs a voice would read as noise (arrows, bullets) made into pauses. A tag ends at the next `<` as well as
// at `>`: `<[^>]+>` rescans to the end of the line from every `<` that has no `>` after it.
export const speakableInline = (line: string): string =>
    linkTexts(linkTexts(line, "![", 0), "[", 1)
        .replaceAll(/<[^<>]+>/gu, "")
        .replaceAll(URL, "$1")
        .replaceAll(/`([^`]*)`/gu, "$1")
        .replaceAll(PATH, "$1")
        .replaceAll(/(\*\*|__|~~)/gu, "")
        .replaceAll(/(^|\s)[*_]([^*_\s][^*_]*)[*_](?=\s|[.,;:!?]|$)/gu, "$1$2")
        .replaceAll(/\s*(?:->|→|⟶|=>|·|•|—|–)\s*/gu, ", ")
        .replaceAll(/\p{Extended_Pictographic}️?/gu, "")
        .replaceAll(/\s+/gu, " ")
        .trim();

// Backticks later on the line make it code in a sentence ("```pnpm build```"), which opens nothing.
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/u;
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u;
const TABLE_ROW = /^\s*\|.*\|\s*$/u;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}/u;
const LIST_MARK = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/u;
const HEADING = /^\s{0,3}#{1,6}\s+/u;
const QUOTE = /^\s{0,3}>\s?/u;

// A sentence ends a line it did not end itself, so a heading or a list item is its own sentence when spoken.
const closed = (text: string): string => (text === "" || /[.!?…:;]$/u.test(text) ? text : `${text}.`);

const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/u;

// A fence runs to its closing fence (or the end, unclosed); a table to its last row.
const fenceEnd = (lines: readonly string[], index: number, opener: string): number => {
    for (let end = index + 1; end < lines.length; end += 1) {
        const close = CLOSING_FENCE.exec(lines[end]!)?.[1];
        if (close !== undefined && close.startsWith(opener)) {
            return end;
        }
    }
    return lines.length;
};
const tableEnd = (lines: readonly string[], index: number): number => {
    let end = index;
    while (end + 1 < lines.length && TABLE_ROW.test(lines[end + 1]!)) {
        end += 1;
    }
    return end;
};

// What one line, or the block starting at it, says: a sentence of its own (`whole`: an announcement, a heading, a list
// item), a line of running prose, or nothing (a blank line or a rule, which ends the paragraph before it).
interface Unit {
    readonly text: string;
    readonly whole: boolean;
}
// A unit and the index of the line after it.
interface UnitRead {
    readonly unit: Unit | undefined;
    readonly next: number;
}

const unitAt = (lines: readonly string[], index: number, phrases: Phrases, brief: boolean): UnitRead => {
    const line = lines[index]!;
    const opener = FENCE.exec(line)?.[1];
    if (opener !== undefined) {
        const end = fenceEnd(lines, index, opener);
        const unit = brief ? undefined : { text: phrases.code(Math.max(1, end - index - 1)), whole: true };
        return { unit, next: end + 1 };
    }
    if (TABLE_ROW.test(line)) {
        const end = tableEnd(lines, index);
        if (brief) {
            return { unit: undefined, next: end + 1 };
        }
        const rows = lines.slice(index, end + 1).filter((row) => !TABLE_RULE.test(row)).length - 1;
        return { unit: { text: phrases.table(Math.max(1, rows)), whole: true }, next: end + 1 };
    }
    if (brief && (HEADING.test(line) || LIST_MARK.test(line))) {
        return { unit: undefined, next: index + 1 };
    }
    const words = RULE.test(line) ? "" : speakableInline(line.replace(HEADING, "").replace(QUOTE, "").replace(LIST_MARK, ""));
    if (words === "") {
        const image = line.trim().startsWith("![");
        return { unit: image ? { text: phrases.image, whole: true } : undefined, next: index + 1 };
    }
    return { unit: { text: words, whole: HEADING.test(line) || LIST_MARK.test(line) }, next: index + 1 };
};

// Both reading modes follow the same fences, including when a reply ends halfway through a block.
const spokenText = (markdown: string, language: string, brief: boolean): string => {
    const phrases = phrasesFor(language);
    const lines = markdown.split(/\r?\n/u);
    const spoken: string[] = [];
    let paragraph: string[] = [];
    const flush = (): void => {
        if (paragraph.length > 0) {
            spoken.push(closed(paragraph.join(" ")));
            paragraph = [];
        }
    };
    for (let index = 0; index < lines.length; ) {
        const { unit, next } = unitAt(lines, index, phrases, brief);
        index = next;
        if (unit === undefined || unit.whole) {
            flush();
        }
        if (unit?.whole === true) {
            spoken.push(closed(unit.text));
        } else if (unit !== undefined) {
            paragraph.push(unit.text);
        }
    }
    flush();
    return spoken.join(" ");
};

/** A written reply as words to read aloud whole, in its language: code and tables announced, never spelled out. */
export const speakableMarkdown = (markdown: string, language: string): string => spokenText(markdown, language, false);

// How long a sentence may run before it is cut at a comma: a local voice speaks one sentence before the next is made,
// so a very long one is a long silence before anything is heard.
const LONGEST = 220;

const cutLong = (sentence: string): string[] => {
    if (sentence.length <= LONGEST) {
        return [sentence];
    }
    const parts: string[] = [];
    let rest = sentence;
    while (rest.length > LONGEST) {
        const window = rest.slice(0, LONGEST);
        const at = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "), window.lastIndexOf(": "));
        const cut = at > LONGEST / 3 ? at + 1 : (window.lastIndexOf(" ") > 0 ? window.lastIndexOf(" ") : LONGEST);
        parts.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
    }
    if (rest !== "") {
        parts.push(rest);
    }
    return parts;
};

// Ends of sentences: terminal punctuation followed by a space and a capital or a digit, or a line break. "e.g. the"
// and "v1.2.3" stay whole, since neither is followed by a capital.
const SENTENCE_END = /(?<=[.!?…])\s+(?=[\p{Lu}\d"„«(])|\n+/u;

/** Text cut into the sentences a voice says one at a time; a short one rides with the next. */
export const sentencesOf = (text: string): string[] => {
    const raw = text
        .split(SENTENCE_END)
        .map((sentence) => sentence.trim())
        .filter((sentence) => sentence !== "");
    const merged: string[] = [];
    for (const sentence of raw) {
        const last = merged.at(-1);
        if (last !== undefined && last.length < 24) {
            merged[merged.length - 1] = `${last} ${sentence}`;
        } else {
            merged.push(sentence);
        }
    }
    return merged.flatMap(cutLong);
};

// The words a short answer keeps when no model wrote one: the reply's opening sentences up to WORDS_KEPT words, and
// its closing question when it asks one, since that is what the person has to answer.
const WORDS_KEPT = 45;

const wordCount = (text: string): number => text.split(/\s+/u).filter((word) => word !== "").length;

/**
 * The reply as it would be said whole, where it is short and plain enough that nobody has to make it so: a few sentences with
 * no code, list or name in them that a voice cannot say. Undefined for any other. Asked of a model, "Which song do you mean?"
 * took fourteen seconds to come back as itself (2026-12-31).
 */
export const spokenAsWritten = (markdown: string, language: string): string | undefined => {
    const whole = speakableMarkdown(markdown, language);
    return whole !== "" && !markdown.includes("`") && markdown.search(PATH) === -1 && markdown.search(URL) === -1 && wordCount(whole) <= WORDS_KEPT && spokenFallback(markdown, language) === whole ? whole : undefined;
};

/** A reply as a few spoken sentences, without a model: how it opens, and what it asks. */
export const spokenFallback = (markdown: string, language: string): string => {
    const sentences = sentencesOf(spokenText(markdown, language, true));
    const kept: string[] = [];
    let words = 0;
    for (const sentence of sentences) {
        const more = wordCount(sentence);
        if (kept.length > 0 && words + more > WORDS_KEPT) {
            break;
        }
        kept.push(sentence);
        words += more;
    }
    const question = sentences.findLast((sentence) => sentence.endsWith("?"));
    if (question !== undefined && !kept.includes(question)) {
        kept.push(question);
    }
    return kept.join(" ");
};
