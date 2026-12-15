import type { ChildBlocker, ChildNewsKind, TranscriptChildNews } from "@intentic/sandbox-contract/events/transcript";
import type { IconName, Tone } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";

/* NEWS ABOUT SUBAGENTS, AS AN EVENT: what the sandbox told the agent about one of its subagents between start and report
   (child-news.ts), drawn on the owner's own edge, since it went to the agent the way a prompt does, but never as the
   owner's bubble (2026-11-26). News that arrives back to back is one block.

   Redrawn 2026-12-02, after the owner found the first drawing unreadable: a subagent's name and "moved here from omen"
   wrapped into a ragged pair beside a clock, under them the sandbox's whole sentence to the agent in amber, then an
   "Open Devices" on a line of its own. Now every block is two lines and the names: who (one subagent's name, or how
   many), then ONE sentence in the reader's words saying what became of it and why, with the one press that fixes the
   cause beside it. What the agent was actually told is one press away on each name. */

// How each kind reads at a glance: a failure the agent must act on in red, a move or a question in amber, the rest quiet.
const TONE = {
    movedHere: `warning`,
    stopped: `danger`,
    restarted: `neutral`,
    otherModel: `warning`,
    fellBack: `warning`,
    working: `neutral`,
    notStarted: `danger`,
    allowed: `neutral`,
    messageLost: `danger`,
    answerLost: `danger`,
    question: `warning`,
    landed: `success`,
    landConflict: `danger`,
    drift: `warning`,
    waiting: `warning`,
} as const satisfies Record<ChildNewsKind, Tone>;

// The glyph in a block's mark (NoticeMark): what kind of thing became of it. A neutral tone draws a bead instead.
const ICON = {
    movedHere: `arrow-down-left`,
    stopped: `stop`,
    restarted: `refresh`,
    otherModel: `repeat`,
    fellBack: `arrow-down`,
    working: `play`,
    notStarted: `times`,
    allowed: `check`,
    messageLost: `link-broken`,
    answerLost: `link-broken`,
    question: `question-circle`,
    landed: `check`,
    landConflict: `git-branch`,
    drift: `git-branch`,
    waiting: `pause`,
} as const satisfies Record<ChildNewsKind, IconName>;

export const newsTone = (news: TranscriptChildNews): Tone => TONE[news.kind];

/** What became of it, in a few words of the reader's language, said after its name. */
export const newsLabel = (news: TranscriptChildNews): string => {
    switch (news.kind) {
        case `movedHere`:
            return t(`chat.noticeNews.kind.movedHere`, { runner: news.runner ?? `` });
        case `otherModel`:
            return t(`chat.noticeNews.kind.otherModel`, { model: news.model ?? `` });
        case `fellBack`:
            return t(`chat.noticeNews.kind.fellBack`, { model: news.model ?? `` });
        default:
            return t(`chat.noticeNews.kind.${news.kind}`);
    }
};

// Worst first: a block wears the loudest tone among its lines.
const RANK: readonly Tone[] = [`danger`, `warning`, `info`, `success`, `neutral`];

// A sentence ends at a stop followed by a space or the end, so a version ("0.0.0") or a file name never cuts it.
const SENTENCE = /^[\s\S]*?[.!?](?=\s|$)/u;

/** A cause's first sentence; the whole of it is in each line's "what the agent was told". */
export const firstSentence = (text: string): string => (SENTENCE.exec(text.trim())?.[0] ?? text).trim();

// Why a runner could not take a subagent, in the daemon's own words (runner-dispatch.ts): its preparation failed, and the
// commonest reason, a runner on an older build, read as the fix it needs rather than the agent-facing sentence.
const PREP_FAILED = /^Preparing the runner's workspace failed: /u;
const OUTDATED = /^the runner "[^"]*" runs an older build \(/u;

const capital = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** A subagent's name for a reader: its title where one is known, else its id. */
export type NameOf = (id: string) => string;

// A sibling that keeps a waiting subagent from starting, by its name, and how it stands.
const blockerLine = (blocker: ChildBlocker, nameOf: NameOf): string => t(`chat.noticeNews.blocker.${blocker.stands}`, { name: nameOf(blocker.child) });

/** One piece of news as one sentence: what became of the subagent, and why where the news says. */
export const newsSentence = (news: TranscriptChildNews, nameOf: NameOf = (id) => id): string => {
    const label = capital(newsLabel(news));
    if (news.kind === `waiting` && news.blockers !== undefined) {
        return `${label}: ${news.blockers.map((blocker) => blockerLine(blocker, nameOf)).join(`; `)}`;
    }
    if (news.cause === undefined) {
        return label;
    }
    if (news.kind === `movedHere`) {
        const failure = news.cause.replace(PREP_FAILED, ``);
        return OUTDATED.test(failure) ? t(`chat.noticeNews.movedOutdated`, { runner: news.runner ?? `` }) : `${label}: ${firstSentence(failure)}`;
    }
    return `${label}: ${firstSentence(news.cause)}`;
};

/** The one press that fixes what a block reports: a runner that could not take a subagent is looked into on its page. */
export interface NewsFix {
    readonly label: string;
    // The runner whose page in Devices it opens; absent opens the Devices board.
    readonly runner: string | undefined;
}

const fixOf = (items: readonly TranscriptChildNews[]): NewsFix | undefined => {
    const moved = items.filter((news) => news.kind === `movedHere`);
    if (moved.length === 0) {
        return undefined;
    }
    const runners = new Set(moved.map((news) => news.runner));
    const runner = runners.size === 1 ? [...runners][0] : undefined;
    const outdated = runner !== undefined && moved.every((news) => OUTDATED.test((news.cause ?? ``).replace(PREP_FAILED, ``)));
    return { label: outdated ? t(`chat.noticeNews.update`, { runner }) : t(`chat.noticeNews.openDevices`), runner };
};

export interface NewsBlock {
    // Over more than one line, how many; absent over one, whose own name heads it.
    readonly heading: string | undefined;
    // The one sentence every line says (the one line's own, for one); absent where they say different things, and each
    // line then says its own label.
    readonly sentence: string | undefined;
    readonly tone: Tone;
    readonly icon: IconName;
    readonly fix: NewsFix | undefined;
}

export const newsBlock = (items: readonly TranscriptChildNews[], nameOf?: NameOf): NewsBlock => {
    const sentences = new Set(items.map((news) => newsSentence(news, nameOf)));
    const tone = RANK.find((rank) => items.some((news) => newsTone(news) === rank)) ?? `neutral`;
    // SAFETY of `!`: a block is never empty (noticeLayout.ts draws a group at its first row), and `tone` is one of theirs.
    const loudest = items.find((news) => newsTone(news) === tone) ?? items[0]!;
    return {
        heading: items.length > 1 ? t(`chat.noticeNews.count`, { count: items.length }, items.length) : undefined,
        sentence: sentences.size === 1 ? [...sentences][0] : undefined,
        tone,
        icon: ICON[loudest.kind],
        fix: fixOf(items),
    };
};
