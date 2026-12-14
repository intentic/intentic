import type { ShareLinkSource, ShareLinksUnavailable } from "@intentic/sandbox-contract/schemas/share-link";
import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { ShareAccessKind } from "./shareLinkDraft";

// How shared links are named and drawn. The access glyphs are a vocabulary: the dialog's answers and the preview
// extension's list (its own copy of this table, being an extension) wear the same three.

export const ACCESS_GLYPH = { link: `globe`, password: `key`, invite: `users` } as const satisfies Record<ShareAccessKind, IconName>;

/** The dialog's heading for what is being shared. */
export const shareHeading = (kind: ShareLinkSource["kind"]): string =>
    kind === `file`
        ? t(`shareLinks.words.shareFile`)
        : kind === `folder`
          ? t(`shareLinks.words.shareFolder`)
          : t(`shareLinks.words.shareConversation`);

/** Why no link can be made now, and what to do instead: a headline and one sentence. */
export interface UnavailableWords {
    readonly title: string;
    readonly body: string;
}

export const unavailableWords = (reason: ShareLinksUnavailable | undefined): UnavailableWords => {
    switch (reason) {
        case `no-platform`:
            return { title: t(`shareLinks.words.noPlatform`), body: t(`shareLinks.words.noPlatformBody`) };
        case `not-offered`:
            return { title: t(`shareLinks.words.notOffered`), body: t(`shareLinks.words.notOfferedBody`) };
        default:
            return { title: t(`shareLinks.words.unreachable`), body: t(`shareLinks.words.unreachableBody`) };
    }
};
