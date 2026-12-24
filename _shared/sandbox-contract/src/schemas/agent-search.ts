import { z } from "zod";

// The board's search over what conversations said: the query, and what came back with its evidence.

// Spaces count, at the ends too: " ui " is the word, not "build" or "quit", and a box that trimmed them made the one
// cheap way to say "a whole word" impossible. A run of whitespace reads as one space, because every searched line is
// collapsed the same way, and a line's own start and end read as a space, so " fix" still finds a line opening "fix".
// One rule for the board's local tier, the daemon's index and its overlay, so the tiers never disagree on a hit.
export const MIN_SEARCH_CHARS = 2;

// The query as it is matched: whitespace runs folded to one space, never trimmed.
export const searchTermOf = (query: string): string => query.replace(/\s+/gu, " ");

// Whether a term is long enough to search: its spaces don't count toward the floor, or " a" would match most lines.
export const searchable = (term: string): boolean => term.trim().length >= MIN_SEARCH_CHARS;

// Where `term` starts in `line`, reading the line's ends as spaces; -1 when absent. Both are already folded to the
// same case.
export const indexOfTerm = (line: string, term: string): number => {
    const at = ` ${line} `.indexOf(term);
    return at === -1 ? -1 : Math.min(line.length, Math.max(0, at - 1));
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
const opensWord = (line: string, at: number): boolean => at === 0 || /[\s"'“‘(]/u.test(line[at - 1] ?? "") || /\s/u.test(line[at] ?? "");

// Where in the line the quote is taken from: the first hit that is the word itself, else the first there is.
const quotedAt = (folded: string, term: string): number => {
    const first = indexOfTerm(folded, term);
    for (let at = first; at !== -1; at = folded.indexOf(term, at + 1)) {
        if (opensWord(folded, at)) {
            return at;
        }
    }
    return first;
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
 * The part of `line` a card quotes for `term` (already folded, as `indexOfTerm` takes it): the hit near its start, cut
 * between words at both ends. A line that does not hold the term is quoted from its opening.
 */
export const quoteOf = (line: string, term: string, caseSensitive: boolean): string => {
    const fold = (text: string): string => (caseSensitive ? text : text.toLowerCase());
    const hit = Math.max(0, quotedAt(fold(line), term));
    const near = Math.max(0, hit - AROUND_CHARS);
    const around = line.slice(near, hit + AROUND_CHARS);
    // A term typed with such a mark in it is found only in the words as written.
    const plain = unformatted(around);
    const text = indexOfTerm(fold(plain), term) === -1 ? around : plain;
    const at = Math.max(0, quotedAt(fold(text), term));
    const start = quoteStart(text, at);
    const end = quoteEnd(text, start, at + term.length);
    const opens = near === 0 && start === 0;
    const closes = near + around.length === line.length && end === text.length;
    return `${opens ? "" : "…"}${text.slice(start, end)}${closes ? "" : "…"}`;
};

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
});
// Why a row survived the filter: the matched line, windowed, and who said it. `speaker` rides with the text since agent
// prose alone can read as something the user typed.
export const SpeakerSchema = z.enum(["user", "agent"]);
export type Speaker = z.infer<typeof SpeakerSchema>;
export const MatchSnippetSchema = z.object({
    text: z.string().describe("The matching line, with a little either side of it."),
    speaker: SpeakerSchema.describe(
        "Who said it. Carried with the words rather than beside them, because a line of the agent's prose under a card reads as something you typed until the row says otherwise.",
    ),
    messages: z
        .number()
        .optional()
        .describe(
            "How many messages of the conversation hold the words, this one among them: what tells a conversation about something from one that names it once. Absent where nothing counted them.",
        ),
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
