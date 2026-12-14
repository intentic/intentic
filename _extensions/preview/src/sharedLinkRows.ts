import { formatDayMonth, timeAgo } from "@intentic/extension-ui/format";
import { t } from "./i18n.js";
import type { ShareLink, ShareLinksList } from "./useShareLinks";

// What one row of the Shared links list says, and what the list says about making links at all. Pure, so the states
// are tested without a mount (sharedLinkRows.test.ts).

// The glyphs the editor's Share dialog marks each answer with (models/share-links/shareLinkWords.ts): one vocabulary,
// copied here since an extension imports nothing from the app.
export const KIND_GLYPH = { file: `file`, folder: `folder`, conversation: `comments` } as const;
export const ACCESS_GLYPH = { link: `globe`, password: `key`, invite: `users` } as const;

export const accessWords = (link: ShareLink): string => {
    const access = link.access;
    if (access.kind === `link`) {
        return t(`sharedLinks.anyone`);
    }
    if (access.kind === `password`) {
        return t(`sharedLinks.password`);
    }
    const [first = ``] = access.emails;
    return access.emails.length > 1 ? t(`sharedLinks.invitedMore`, { first, n: access.emails.length - 1 }) : first;
};

export const expiryWords = (link: ShareLink, now = Date.now()): string => {
    if (link.expiresAt === null) {
        return t(`sharedLinks.neverExpires`);
    }
    return link.state === `expired` || link.expiresAt <= now
        ? t(`sharedLinks.expiredOn`, { date: formatDayMonth(link.expiresAt) })
        : t(`sharedLinks.expires`, { date: formatDayMonth(link.expiresAt) });
};

export const viewWords = (link: ShareLink, now = Date.now()): string =>
    link.lastViewedAt === null
        ? t(`sharedLinks.notOpened`)
        : t(`sharedLinks.views`, { n: link.views, when: timeAgo(link.lastViewedAt, { now, days: true }) }, link.views);

export interface StateBadge {
    readonly variant: `info` | `neutral` | `warning` | `danger`;
    readonly label: string;
}

// Only a state that asks something of the reader wears a badge; a live link is the default and says nothing.
export const badgeOf = (link: ShareLink): StateBadge | undefined => {
    switch (link.state) {
        case `pending`:
            return { variant: `info`, label: t(`sharedLinks.state.pending`) };
        case `expired`:
            return { variant: `neutral`, label: t(`sharedLinks.state.expired`) };
        case `held`:
            return { variant: `warning`, label: t(`sharedLinks.state.held`) };
        case `failed`:
            return { variant: `danger`, label: t(`sharedLinks.state.failed`) };
        default:
            return undefined;
    }
};

export interface ListNote {
    readonly text: string;
    readonly tone: `default` | `warning`;
}

/** Why no link can be made now, said in the list where its links would be; undefined while links can be made. */
export const noteOf = (list: ShareLinksList): ListNote | undefined => {
    if (list.available) {
        return undefined;
    }
    switch (list.unavailable) {
        case `unreachable`:
            return { text: t(`sharedLinks.unreachable`), tone: `warning` };
        case `not-offered`:
            return { text: t(`sharedLinks.notOffered`), tone: `default` };
        default:
            return { text: t(`sharedLinks.noPlatform`), tone: `default` };
    }
};

/** A sandbox with no platform has never had a link and never will: the section stays away rather than say so each visit. */
export const listShown = (list: ShareLinksList): boolean => list.links.length > 0 || list.available || list.unavailable === `unreachable`;

/** Whether a press may act on the link: one held after a report waits on the platform's people, not on Update. */
export const changeable = (link: ShareLink): boolean => link.state !== `held`;

/** Whether its address still opens anything worth copying. */
export const copyable = (link: ShareLink): boolean => link.state !== `expired` && link.state !== `removed`;
