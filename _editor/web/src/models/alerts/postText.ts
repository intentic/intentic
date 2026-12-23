// A post's words as the place it came from draws them: addresses open, and on X a name or a tag leads to its page there.
// Nothing else in them is read: they are a stranger's, and never markup.

export interface PostPart {
    readonly text: string;
    /** Where a press on it goes; without one it is words. */
    readonly href?: string;
}

const MARKED =
    /https?:\/\/[^\s<>"]+|(?<![\p{L}\p{N}_@/.])@[A-Za-z0-9_]{1,15}(?![\p{L}\p{N}_@.])|(?<![\p{L}\p{N}_&/])#[\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*/gu;
// What a sentence puts after an address is not part of it.
const TRAILING = /[.,:;!?'"\])}…]+$/u;

const onX = (url: string | undefined): boolean =>
    url !== undefined && URL.canParse(url) && /^(?:www\.)?(?:x|twitter)\.com$/u.test(new URL(url).hostname);

const hrefOf = (marked: string, x: boolean): string | undefined => {
    if (marked.startsWith(`http`)) {
        return URL.canParse(marked) ? marked : undefined;
    }
    if (!x) {
        return undefined;
    }
    return marked.startsWith(`@`) ? `https://x.com/${marked.slice(1)}` : `https://x.com/hashtag/${encodeURIComponent(marked.slice(1))}`;
};

const partsOf = (text: string, x: boolean): readonly PostPart[] => {
    const parts: PostPart[] = [];
    let from = 0;
    for (const match of text.matchAll(MARKED)) {
        const marked = match[0].startsWith(`http`) ? match[0].replace(TRAILING, ``) : match[0];
        const href = hrefOf(marked, x);
        if (href === undefined) {
            continue;
        }
        if (match.index > from) {
            parts.push({ text: text.slice(from, match.index) });
        }
        parts.push({ text: marked, href });
        from = match.index + marked.length;
    }
    return from < text.length ? [...parts, { text: text.slice(from) }] : parts;
};

/**
 * The words by paragraph, each run of one either plain or a link. By paragraph so the card draws the space between two of
 * them itself: a blank line kept as a line is a line of a folded post spent on nothing. `url` is where the post itself is,
 * which says whose names these are.
 */
export const postParagraphs = (words: string, url?: string): readonly (readonly PostPart[])[] => {
    const x = onX(url);
    return words
        .split(/\n\s*\n/u)
        .map((paragraph) => paragraph.trim())
        .filter((paragraph) => paragraph !== ``)
        .map((paragraph) => partsOf(paragraph, x));
};
