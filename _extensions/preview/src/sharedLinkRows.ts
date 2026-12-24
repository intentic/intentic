import { formatDayMonth, timeAgo } from "@intentic/extension-ui/format";
import { t } from "./i18n.js";
import type { ShareLink, ShareLinksList } from "./useShareLinks";

// What a shared link's row in the Shared list says, and what the list says about making links at all. Pure, so the
// states are tested without a mount (sharedLinkRows.test.ts).

// The glyphs the editor's Share dialog marks each answer with (models/share-links/shareLinkWords.ts): one vocabulary,
// copied here since an extension imports nothing from the app.
export const KIND_GLYPH = { file: `file`, folder: `folder`, conversation: `comments` } as const;
export const ACCESS_GLYPH = { link: `globe`, password: `key`, invite: `users` } as const;

/** compat(daemon<1.470.0): a conversation live from such a sandbox is open to anyone with its link, for good, and nobody counts who opens it. */
export const isPage = (link: ShareLink, list: ShareLinksList | undefined): boolean => link.keptBy === `sandbox` && list?.keepsHere === undefined;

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

/**
 * Why no snapshot can be made now, said in the list where its links are; undefined while one can be made. A sandbox with
 * no platform and no snapshots has never had one and never will, so it is not told so each visit; one that has some, or
 * whose platform is only out of reach, is.
 */
export const noteOf = (list: ShareLinksList): ListNote | undefined => {
    if (list.available || (list.links.every((link) => link.keptBy === `sandbox`) && list.unavailable !== `unreachable`)) {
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
