// How well a typed word matches a name, as one graded number the pickers rank by. Shared by the model list and the
// composer's `@` picker so "high" puts the effort named High above a model whose name merely contains "HighSpeed".

// Lowercase and strip separators, so "gpt5" matches "GPT-5" and "45" matches "4.5".
export const normalize = (text: string): string => text.toLowerCase().replace(/[\s.\-_]/g, ``);

// Best first. A word starts after a non-letter, non-digit (a dot inside a version number excepted) or at a
// lower-to-upper case change ("HighSpeed" has two); a whole word also ends at one of the first kind, so "high" is a whole word in "Gemini (High)" and "X-High" but only a
// word start in "HighSpeed".
export const MATCH = {
    none: 0,
    // Somewhere inside a word: "igh" in "High".
    infix: 1,
    // A word start in a secondary field (a provider, a badge), never the row's own name.
    related: 2,
    wordStart: 3,
    word: 4,
    // The name opens with it.
    prefix: 5,
    exact: 6,
} as const;

// Matches at or above this read as meant; below it, as a coincidence of letters.
export const MEANT = MATCH.related;

// `charAt` past either end is "", which is no word character: the text's edges count as word edges.
const isWordChar = (char: string): boolean => /[\p{L}\p{N}]/u.test(char);
const isSeparator = (char: string): boolean => /[\s.\-_]/.test(char);

// The level of `query` in `text`: the best of every place it occurs, with separators ignored on both sides.
export const matchLevel = (query: string, text: string): number => {
    const needle = normalize(query);
    if (needle === ``) {
        return MATCH.none;
    }
    // The normalized text, and where each of its characters sat in the original, to read word edges there.
    let norm = ``;
    const at: number[] = [];
    for (let index = 0; index < text.length; index++) {
        const char = text.charAt(index);
        if (!isSeparator(char)) {
            norm += char.toLowerCase();
            at.push(index);
        }
    }
    if (norm === needle) {
        return MATCH.exact;
    }
    // Every position asked about is a found index into `norm`, so `at` holds it.
    const rawOf = (position: number): number => at[position] ?? 0;
    // A dot between digits is inside a version, not between words: "Opus 5" is not a whole word of "Opus 5.5".
    const joins = (raw: number): boolean => isWordChar(text.charAt(raw)) || (text.charAt(raw) === `.` && /\d/.test(text.charAt(raw - 1)) && /\d/.test(text.charAt(raw + 1)));
    const startsWord = (position: number): boolean => {
        const raw = rawOf(position);
        const before = text.charAt(raw - 1);
        return (raw === 0 || !joins(raw - 1)) || (/\p{Ll}/u.test(before) && /\p{Lu}/u.test(text.charAt(raw)));
    };
    const endsWord = (end: number): boolean => end === norm.length || !joins(rawOf(end - 1) + 1);
    let best: number = MATCH.none;
    for (let found = norm.indexOf(needle); found !== -1; found = norm.indexOf(needle, found + 1)) {
        const level = found === 0 ? MATCH.prefix : startsWord(found) ? (endsWord(found + needle.length) ? MATCH.word : MATCH.wordStart) : MATCH.infix;
        best = Math.max(best, level);
    }
    return best;
};

// The best level over a row's names (label, id), and its secondary fields only as `related` at most.
export const bestMatch = (query: string, names: readonly (string | undefined)[], secondary: readonly (string | undefined)[] = []): number => {
    const own = Math.max(MATCH.none, ...names.map((name) => (name === undefined ? MATCH.none : matchLevel(query, name))));
    if (own >= MATCH.wordStart) {
        return own;
    }
    const other = Math.max(MATCH.none, ...secondary.map((text) => (text === undefined ? MATCH.none : matchLevel(query, text))));
    return Math.max(own, other >= MATCH.wordStart ? MATCH.related : other > MATCH.none ? MATCH.infix : MATCH.none);
};
