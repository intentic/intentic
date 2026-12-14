import type { ShareLink, ShareLinkSource } from "@intentic/sandbox-contract/schemas/share-link";
import { readonly, shallowRef } from "vue";

// The app's one Share dialog, asked for from wherever a file, a folder or a conversation is (an answer's file chips, the
// file tree's menu, an open file's bar, a chat's menu, the preview extension's list through `api.shareLinks`) and drawn
// once by the shell (features/share-links/ShareLinkHost.vue). Each ask answers the link the dialog closed on, or nothing.

export type ShareLinkTarget =
    /** A new link to `source`, headed `title` (a conversation's name; a path's own name when absent). */
    | { readonly source: ShareLinkSource; readonly title?: string | undefined }
    /** Who may open a link already made, and until when: the dialog's edit mode. */
    | { readonly id: string };

interface ShareLinkAsk {
    readonly target: ShareLinkTarget;
    readonly settle: (link: ShareLink | undefined) => void;
}

// allow(module-state): the one dialog on screen, asked for by any surface and drawn by the shell
const asked = shallowRef<ShareLinkAsk>();
export const shareLinkAsk = readonly(asked);

/** Puts the dialog away, answering whoever asked with what it made, if anything. */
export const settleShareLink = (link?: ShareLink): void => {
    const ask = asked.value;
    asked.value = undefined;
    ask?.settle(link);
};

/** Opens the Share dialog on `target`, closing one already open (whose asker hears nothing was made). */
export const askShareLink = (target: ShareLinkTarget): Promise<ShareLink | undefined> => {
    settleShareLink();
    return new Promise((resolve) => {
        asked.value = { target, settle: resolve };
    });
};
