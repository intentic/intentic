import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { LiveHeld, ShareHow, ShareSource, SnapshotHeld } from "./shareHow";
import type { ShareAccessKind } from "./shareLinkDraft";

// How shares are named and drawn. The glyphs are a vocabulary: the dialog's answers and the preview extension's list of
// everything shared (its own copy of these tables, being an extension) wear the same ones.

export const ACCESS_GLYPH = { link: `globe`, password: `key`, invite: `users` } as const satisfies Record<ShareAccessKind, IconName>;

/** Live is served from this sandbox (the glyph the Ports list gives the sandbox's own), a Snapshot kept off it by Intentic. */
export const HOW_GLYPH = { live: `server`, snapshot: `cloud` } as const satisfies Record<ShareHow, IconName>;

export const howWord = (how: ShareHow): string => (how === `live` ? t(`shareLinks.how.live`) : t(`shareLinks.how.snapshot`));

/** Who may open a shared link, as its answer in the dialog is worded. */
export const accessWord = (kind: ShareAccessKind): string =>
    kind === `password` ? t(`shareLinks.words.accessPassword`) : kind === `invite` ? t(`shareLinks.words.accessInvite`) : t(`shareLinks.words.accessLink`);

/** The dialog's heading for what is being shared. */
export const shareHeading = (kind: ShareSource["kind"]): string => {
    switch (kind) {
        case `file`:
            return t(`shareLinks.words.shareFile`);
        case `folder`:
            return t(`shareLinks.words.shareFolder`);
        case `app`:
            return t(`shareLinks.words.shareApp`);
        default:
            return t(`shareLinks.words.shareConversation`);
    }
};

/** Why a way cannot be picked, in the line under its row. */
export const heldWords = (held: SnapshotHeld | LiveHeld): string => {
    switch (held) {
        case `app`:
            return t(`shareLinks.how.heldApp`);
        case `no-platform`:
            return t(`shareLinks.how.heldNoPlatform`);
        case `not-offered`:
            return t(`shareLinks.how.heldNotOffered`);
        case `in-outbox`:
            return t(`shareLinks.how.heldInOutbox`);
        case `no-address`:
            return t(`shareLinks.how.heldNoAddress`);
        default:
            return t(`shareLinks.words.unreachable`);
    }
};
