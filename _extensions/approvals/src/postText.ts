// What a post is, read off a body that could come from anywhere: `platform` is a bare string by contract, so an
// unrecognised one just shows the words instead of a wrong answer. Rules live in one module since four sections must
// agree on the same post.

import { formatCount, formatElapsed } from "@intentic/extension-ui/format";
import { messageLimitOf } from "@intentic/sandbox-contract/message-limits";
import { type ApprovalSummary, pastLimit, postLength, type PostLimit } from "@intentic/sandbox-contract/schemas/approvals";
import { t } from "./i18n";
import type { PlatformCatalogEntry } from "./usePlatformCatalog";

// Over the limit, a post doesn't post at all; absent means no known cap, so it just shows a plain count. The limit is the
// one the card naming the platform declares (`channel.messageLimit`), the same number its gateway spills a reply at and
// its backend refuses a published post past. A catalog in which no card declares one at all came from a daemon before
// extension API 2.54.0 (2026-11-26), whose cards carried none: the frozen table that daemon counted by answers then.
export const limitOf = (platform: string, catalog: ReadonlyMap<string, PlatformCatalogEntry>): number | undefined =>
    [...catalog.values()].some((entry) => entry.messageLimit !== undefined) ? catalog.get(platform.toLowerCase())?.messageLimit : messageLimitOf(platform);

/** A post's length, once there is something to say about it. */
export interface PostSize {
    readonly words: string;
    readonly over: boolean;
    /** The daemon refuses a yes to it as it stands. */
    readonly refused?: boolean;
    /** The connected account that would take it, once its card says it may post longer. */
    readonly account?: string | undefined;
}

/** A length against its limit, as a reader sees it: "325 / 280". */
export const outOf = (count: number, limit: number): string => `${formatCount(count)} / ${formatCount(limit)}`;

/** What stands between a post and a yes when it is past the limit the daemon holds it to; undefined when nothing does. */
export const refusedLength = (item: ApprovalSummary, limits: Readonly<Record<string, PostLimit>> | undefined): string | undefined => {
    const held = limits?.[item.id];
    return item.kind === `post` && held !== undefined && pastLimit(item.content, held)
        ? t(`approvalsView.tooLong`, { length: outOf(postLength(item.content, held.count), held.limit) })
        : undefined;
};

// On a titled platform, `title` is the headline; elsewhere, or on any reply, it's the agent's own note.
const TITLED = new Set([`blog`, `devto`, `ghost`, `hackernews`, `linkedin`, `medium`, `reddit`, `substack`, `wordpress`, `youtube`]);

export const isReply = (target?: string): boolean => target?.startsWith(`http`) === true;

export const postsATitle = (platform: string, target?: string): boolean => TITLED.has(platform.toLowerCase()) && !isReply(target);

/** The line a post is known by where it is not read whole: its headline where one is published, else its opening words. Never
 *  the agent's note, which is about the post and heads nothing that goes out. */
export const postOpening = (post: { readonly platform: string; readonly target?: string; readonly title?: string; readonly content: string }): string =>
    (postsATitle(post.platform, post.target) ? post.title : undefined) ?? post.content.trimStart().split(`\n`)[0] ?? ``;

// What an edit may change: the post, and the headline where published, since a rewrite re-posts the whole file. An
// unpublished `title` is the agent's note, never overwritten; no change resolves to `undefined`, not a write.
export interface PostEdit {
    readonly content: string;
    readonly title?: string;
}

export const postEdit = (
    post: { readonly platform: string; readonly target?: string; readonly title?: string; readonly content: string },
    next: { readonly content: string; readonly title: string },
): PostEdit | undefined => {
    // An emptied headline means unchanged, not blank: saving as typed leaves no field to disable while retyping, and
    // reddit/YouTube both refuse an untitled post.
    const headlined = postsATitle(post.platform, post.target) && next.title.trim() !== ``;
    const title = next.title.trim();
    const changed = next.content !== post.content || (headlined && title !== (post.title ?? ``));
    if (!changed) {
        return undefined;
    }
    return headlined ? { content: next.content, title } : { content: next.content };
};

// Label destination text according to the URL or free-text target.
export interface Destination {
    /** What the reader sees: a place on the platform, or the host when that is all the URL tells us. */
    readonly label: string;
    /** What a reply answers: a thread, one comment in it, or something on a site that says no more. Absent for a plain place. */
    readonly answers?: "thread" | "comment" | "page";
    /** Set only for a target that is somewhere to GO, so the row can offer to open it. */
    readonly href?: string;
}

// One more segment past /comments/<id>/<slug>/ means a single comment; a query string doesn't count.
const REDDIT_THREAD = /^https?:\/\/(?:[\w-]+\.)?reddit\.com\/(r\/[\w-]+)(?:\/comments\/\w+\/[^/]*\/(\w+))?/i;

export const destinationOf = (target: string): Destination => {
    if (!isReply(target)) {
        return { label: target };
    }
    const reddit = REDDIT_THREAD.exec(target);
    const subreddit = reddit?.[1];
    if (subreddit !== undefined) {
        return { label: subreddit, answers: reddit?.[2] === undefined ? `thread` : `comment`, href: target };
    }
    try {
        // The host alone: a reply's path is an id and a slug, which is the part a reader gains nothing from.
        return { label: new URL(target).hostname.replace(/^www\./, ``), answers: `page`, href: target };
    } catch {
        // Starts with "http" but still isn't a URL: shown as written rather than swallowed.
        return { label: target };
    }
};

// What approving a post does, as its card's title: a post's own words are the thing under review, so they are read under it.
export const postAct = (platformName: string, target: string | undefined): string => {
    if (target === undefined) {
        return t(`act.post`, { platform: platformName });
    }
    const { label, answers } = destinationOf(target);
    switch (answers) {
        case `thread`:
            return t(`act.replyIn`, { place: label });
        case `comment`:
            return t(`act.replyToComment`, { place: label });
        case `page`:
            return t(`act.replyOn`, { place: label });
        default:
            return t(`act.postTo`, { place: label, platform: platformName });
    }
};

// Time left in the unit the decision is made in: approving starts a hold, not a send. Never zero: the last tick reads
// as "any moment now", since by then the executor already has the post. Rounded up to the second, so the countdown
// never shows less than the post still has left.
export const countdownWords = (msLeft: number): string => (msLeft <= 0 ? t(`postText.anyMomentNow`) : formatElapsed(Math.ceil(msLeft / 1_000)));

// Character-count fold threshold, decided before paint: a screenful of body text; an ordinary post stays whole.
export const LONG_POST = 900;
