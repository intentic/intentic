// How long a post is as its platform counts it, for a card that says how (`channel.messageCount` in its manifest). The
// approvals queue refuses a yes on this number, and the board shows it while the post is written, so both count here.

/** How a card says its platform counts a message; absent is plain string length. */
export type MessageCount = "weighted";

// X's own rules (twitter-text, config v3): every link is 23, every emoji 2, a letter in these ranges 1 and any other 2.
const LINK_WEIGHT = 23;
const WIDE_WEIGHT = 2;
const SINGLE: readonly (readonly [from: number, to: number])[] = [
    [0, 4351],
    [8192, 8205],
    [8208, 8223],
    [8242, 8247],
];

// A link with its scheme written out. X also shortens a bare `example.com`, which needs its list of every top-level
// domain to tell from a file name, so that one counts as written: near the limit it may read short or long by a few.
const LINK = /https?:\/\/(?:[a-z0-9_-]+\.)+[a-z][a-z0-9-]*[a-z0-9](?::\d+)?(?:[/?#][^\s<>"\u{2E80}-\u{9FFF}\u{AC00}-\u{D7AF}\u{FF00}-\u{FFEF}]*)?/giu;
// What ends the sentence rather than the link; a closing bracket is the link's own when it opened one.
const TRAILING = ".,:;!?'\u2019\u2026*";
const linkEnd = (link: string): number => {
    let end = link.length;
    while (end > 0 && (TRAILING.includes(link.charAt(end - 1)) || (link.charAt(end - 1) === ")" && !link.includes("(")))) {
        end -= 1;
    }
    return end;
};

// One emoji as a reader sees it, however many code points: a flag, a keycap, a family. A bare © or ® is text.
const EMOJI =
    /\p{Regional_Indicator}{2}|[#*0-9]\u{FE0F}?\u{20E3}|(?![©®](?!\u{FE0F}))\p{Extended_Pictographic}[\u{FE0F}\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u{200D}\p{Extended_Pictographic}[\u{FE0F}\p{Emoji_Modifier}]*)*/gu;

const weightOf = (letter: string): number => {
    const code = letter.codePointAt(0) ?? 0;
    return SINGLE.some(([from, to]) => code >= from && code <= to) ? 1 : WIDE_WEIGHT;
};

const weighted = (content: string): number => {
    let weight = 0;
    const words = content
        .normalize("NFC")
        .replaceAll(LINK, (link) => {
            weight += LINK_WEIGHT;
            return link.slice(linkEnd(link));
        })
        .replaceAll(EMOJI, () => {
            weight += WIDE_WEIGHT;
            return "";
        });
    for (const letter of words) {
        weight += weightOf(letter);
    }
    return weight;
};

/** A post's length as `count` says its platform measures it. */
export const postLength = (content: string, count?: MessageCount): number => (count === "weighted" ? weighted(content) : content.length);
