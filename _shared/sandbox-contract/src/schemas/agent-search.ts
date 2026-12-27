import { z } from "zod";

// The board's search over what conversations said: the query, and what came back with its evidence.

// HOW A QUERY READS. One rule for the board's local tier, the daemon's index and its overlay, and for the marks on a hit,
// so no two of them disagree on what was found:
// - What is typed is found anywhere, inside a longer word too, and punctuation is taken as typed ("front.sock").
// - A space is any gap between words, at the ends as well: " ic " is the word, wherever it stands ("ic,", "(IC)", a line's
//   own start or end), and "sign in" finds "sign-in". Until 2026-12-25 a space matched only a space, and " mcp " found
//   395 of the 754 conversations that say the word.
// - Two letters find the words that start with them: anywhere inside one, "ic" was in 7,242 conversations of 7,659, and no
//   index could answer it, so each such keystroke read the whole of what was ever said (22 s cold).
// - Several words found together come first; a message that holds them all apart from each other is a match as well, told
//   apart (`apart`), since a query is typed from memory and "sidebar width chat" was in 23 of them and found in none.
export const MIN_SEARCH_CHARS = 2;

// The query as it is matched and shown: whitespace runs folded to one space, never trimmed.
export const searchTermOf = (query: string): string => query.replace(/\s+/gu, " ");

// Whether a term is long enough to search: its spaces don't count toward the floor, or " a" would match most lines.
export const searchable = (term: string): boolean => term.trim().length >= MIN_SEARCH_CHARS;

// What words are made of; everything else is a gap between them.
const LETTER = "[\\p{L}\\p{N}\\p{M}]";
const GAP = "[^\\p{L}\\p{N}\\p{M}]+";
const OPENS = `(?<!${LETTER})`;
const CLOSES = `(?!${LETTER})`;
// Two letters of a script that sets its words apart; two characters of Chinese or Japanese are a word, wherever they stand.
const TWO_LETTERS = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}]{2}$/u;

const literal = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/gu, "\\$&");

/** Whether the term asks for the start of a word: a space typed before it, or two letters alone. */
export const opensOnWord = (term: string): boolean => /^\s/u.test(term) || TWO_LETTERS.test(term.trim());

/** The term's words, where it has several to be found apart; a mark standing alone ("&") is none of them. */
export const wordsApart = (term: string): readonly string[] => {
    const words = [...new Set(term.trim().split(/\s+/u))].filter((word) => new RegExp(LETTER, "u").test(word));
    return words.length > 1 ? words : [];
};

/** A line as an index keeps it: lowercase, its words one space apart, and a space at either end. */
export const indexedLine = (text: string): string => ` ${text.toLowerCase().replace(new RegExp(GAP, "gu"), " ").trim()} `;

interface Patterns {
    readonly together: RegExp;
    // One for each word, where there are several, each found where a word starts.
    readonly apart: readonly RegExp[];
}

const compiled = (term: string, caseSensitive: boolean): Patterns => {
    const flags = caseSensitive ? "gu" : "giu";
    const phrase = term.trim().split(/\s+/u).map(literal).join(GAP);
    return {
        together: new RegExp(`${opensOnWord(term) ? OPENS : ""}${phrase}${/\s$/u.test(term) ? CLOSES : ""}`, flags),
        apart: wordsApart(term).map((word) => new RegExp(`${OPENS}${literal(word)}`, flags)),
    };
};

// The last term compiled: one query is put to every line, title and mark on the screen.
let last: { readonly term: string; readonly caseSensitive: boolean; readonly patterns: Patterns } | undefined;
const patternsOf = (term: string, caseSensitive: boolean): Patterns => {
    if (last?.term !== term || last.caseSensitive !== caseSensitive) {
        last = { term, caseSensitive, patterns: compiled(term, caseSensitive) };
    }
    return last.patterns;
};

export interface TermHit {
    readonly start: number;
    readonly end: number;
}

const hitsOf = (text: string, pattern: RegExp): TermHit[] =>
    [...text.matchAll(pattern)].map(({ index, 0: found }) => ({ start: index, end: index + found.length }));

/** How a text answers a term: its words together as typed, all of them but apart, or not at all. */
export const matchOf = (text: string, term: string, caseSensitive: boolean): "together" | "apart" | undefined => {
    if (term.trim() === "") {
        return undefined;
    }
    const { together, apart } = patternsOf(term, caseSensitive);
    if (text.search(together) !== -1) {
        return "together";
    }
    return apart.length > 0 && apart.every((word) => text.search(word) !== -1) ? "apart" : undefined;
};

/** Where the term stands in a text, in order: the words together, else each of them (a quote may hold only some). */
export const termHits = (text: string, term: string, caseSensitive: boolean): readonly TermHit[] => {
    if (term.trim() === "") {
        return [];
    }
    const { together, apart } = patternsOf(term, caseSensitive);
    const whole = hitsOf(text, together);
    if (whole.length > 0 || apart.length === 0) {
        return whole;
    }
    // "side" and "sidebar" can start at one place: the longer covers the other.
    const each = apart.flatMap((word) => hitsOf(text, word)).sort((a, b) => a.start - b.start || b.end - a.end);
    const marks: TermHit[] = [];
    for (const hit of each) {
        if (hit.start >= (marks.at(-1)?.end ?? 0)) {
            marks.push(hit);
        }
    }
    return marks;
};

// THE QUOTE A HIT IS SHOWN BY: one cut for the board's local tier, the daemon's index and its overlay, so a card reads the
// same whichever of them found it. A message is searched as written and quoted as read: marks that only format it (bold,
// code ticks, a heading's hashes, a link's address, a table's rule) say nothing on a card.
export const SNIPPET_CHARS = 160;
// How far into a message a hit may stand for the quote to open where the message does, and how much stands before it
// otherwise. Short, since a card clamps the quote to its first lines: centred, the hit fell past the clamp on a narrow
// card, which then showed a line without the words it was found by.
const OPENING_CHARS = 60;
const LEAD_CHARS = 36;
// How much of a message either side of the hit is read for its quote: a pasted log is not worth unformatting whole.
const AROUND_CHARS = 600;

const FORMATTING: readonly (readonly [RegExp, string])[] = [
    [/!?\[([^\][]*)\]\([^)\s]*\)/gu, "$1"],
    [/\*\*([^*]+)\*\*/gu, "$1"],
    [/`+/gu, ""],
    [/(^|\s)#{1,6}\s/gu, "$1"],
    [/\|(?:\s?:?-{3,}:?\s?\|)+\s?/gu, ""],
];

const unformatted = (line: string): string => FORMATTING.reduce((text, [mark, plain]) => text.replace(mark, plain), line).trim();

// A place a reader would call the word itself: it opens the line or follows a space, a quote or a bracket. Inside a path,
// an address or a longer name it does not ("artifacts/browser/"), and such a hit is quoted only where there is no better.
const opensWord = (line: string, at: number): boolean => at === 0 || /[\s"'“‘(]/u.test(line[at - 1] ?? "");

// The hit a line is quoted by: the first that is the word itself, else the first there is.
const quotedAt = (line: string, term: string, caseSensitive: boolean): TermHit | undefined => {
    const hits = termHits(line, term, caseSensitive);
    return hits.find(({ start }) => opensWord(line, start)) ?? hits[0];
};

// The first word that begins inside the lead, or one of its folders where the lead is one long path.
const quoteStart = (text: string, at: number): number => {
    if (at <= OPENING_CHARS) {
        return 0;
    }
    const lead = text.slice(at - LEAD_CHARS, at);
    const gap = lead.search(/\s/u);
    return at - LEAD_CHARS + (gap === -1 ? Math.max(0, lead.indexOf("/")) : gap + 1);
};

// The last word that ends inside the quote's length, or the length itself where the hit is one long run past it.
const quoteEnd = (text: string, start: number, least: number): number => {
    const reach = start + SNIPPET_CHARS;
    if (reach >= text.length) {
        return text.length;
    }
    const space = text.lastIndexOf(" ", reach);
    return space > least ? space : reach;
};

/**
 * The part of `line` a card quotes for `term`: the hit near its start, cut between words at both ends. A line that does
 * not hold the term is quoted from its opening.
 */
export const quoteOf = (line: string, term: string, caseSensitive: boolean): string => {
    const hit = quotedAt(line, term, caseSensitive)?.start ?? 0;
    const near = Math.max(0, hit - AROUND_CHARS);
    const around = line.slice(near, hit + AROUND_CHARS);
    // A term typed with such a mark in it is found only in the words as written.
    const plain = unformatted(around);
    const text = quotedAt(plain, term, caseSensitive) === undefined ? around : plain;
    const at = quotedAt(text, term, caseSensitive) ?? { start: 0, end: 0 };
    const start = quoteStart(text, at.start);
    const end = quoteEnd(text, start, at.end);
    const opens = near === 0 && start === 0;
    const closes = near + around.length === line.length && end === text.length;
    return `${opens ? "" : "…"}${text.slice(start, end)}${closes ? "" : "…"}`;
};

// How many filed matches a search quotes unasked: three of the pages the board lists them by. A common word is in most
// conversations there are, and a quote is a message read off the disk.
export const FILED_QUOTES = 120;

// Searches only speech, both sides of the conversation, never thinking, tool output or protocol text, which would
// otherwise match nearly the whole board. Two characters besides spaces at least, the spaces kept as typed;
// `caseSensitive` off means case-insensitive, matching workspace search's own switch.
export const AgentSearchQuerySchema = z.object({
    query: z
        .string()
        .min(MIN_SEARCH_CHARS)
        .refine(searchable, { message: "Too short to search: two characters besides spaces." })
        .describe(
            "What to look for. Searched against what was said, both sides of the conversation, and nothing else: not the thinking, not the tool output, which between them name nearly every identifier in the workspace and would return most of the board.",
        ),
    caseSensitive: z.stringbool().optional().describe("Whether capitals matter."),
    quotes: z.coerce
        .number()
        .int()
        .min(0)
        .optional()
        .describe(
            `How many of the filed conversations found come with the line they were found by, the newest first; ${FILED_QUOTES} unless asked for more. The ones on the board always do. The rest are named and counted, with no words.`,
        ),
});
// Why a row survived the filter: the matched line, windowed, and who said it. `speaker` rides with the text since agent
// prose alone can read as something the user typed.
export const SpeakerSchema = z.enum(["user", "agent"]);
export type Speaker = z.infer<typeof SpeakerSchema>;
export const MatchSnippetSchema = z.object({
    text: z.string().describe("The matching line, with a little either side of it. Empty for a match further down a long answer than was asked to be quoted."),
    speaker: SpeakerSchema.describe(
        "Who said it. Carried with the words rather than beside them, because a line of the agent's prose under a card reads as something you typed until the row says otherwise.",
    ),
    messages: z
        .number()
        .optional()
        .describe(
            "How many messages of the conversation hold the words, this one among them: what tells a conversation about something from one that names it once. Absent where nothing counted them.",
        ),
    apart: z
        .literal(true)
        .optional()
        .describe("The message holds every word of the query, but not together as typed: a weaker match, listed after the ones that do."),
});
export type MatchSnippet = z.infer<typeof MatchSnippetSchema>;
// One matching agent and its evidence; `snippet` is absent for a title match, which the card already shows.
export const AgentMatchSchema = z.object({
    id: z.string().describe("Which conversation matched."),
    snippet: MatchSnippetSchema.optional().describe(
        "Why, in its own words. Absent when the title was the match, which the card already shows: repeating it underneath is noise where evidence was wanted.",
    ),
});
export type AgentMatch = z.infer<typeof AgentMatchSchema>;
// How many agents were actually read, so the board can say a search saw less than the whole fleet.
export const AgentSearchResultSchema = z.object({
    matches: z.array(AgentMatchSchema).describe("What matched, from the live fleet and the archive together."),
    scanned: z
        .number()
        .describe(
            "How many conversations were actually read, so a screen can say when a search saw less than everything rather than implying it saw all of it.",
        ),
    indexing: z
        .boolean()
        .describe(
            "Whether what was said is still being read in the background. True means this answer can still grow, so a screen must say it is incomplete rather than presenting it as the whole list.",
        ),
});
export type AgentSearchResult = z.infer<typeof AgentSearchResultSchema>;
