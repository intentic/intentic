import type { ShareLink, ShareLinkSource } from "@intentic/sandbox-contract/schemas/share-link";
import { computed, shallowRef } from "vue";
import { unregistered } from "../agent-status/agentStatus-standing";
import type { FleetAgent } from "../fleet/useAgents-fleet";

// The app's one Share dialog, asked for from wherever a file, a folder or a conversation is (an answer's file chips, the
// file tree's menu, an open file's bar, a chat's menu, the preview extension's list through `api.shareLinks`) and drawn
// once by the shell (features/share-links/ShareLinkHost.vue). Each ask answers the link the dialog closed on, or nothing.
// An ask made by a press on screen hands over what was pressed, and the panel hangs off it; one with nothing left to point
// at (a menu that has closed, an extension) gets the centred dialog.

export type ShareLinkTarget =
    /** A new link to `source`, headed `title` (a conversation's name; a path's own name when absent). */
    | { readonly source: ShareLinkSource; readonly title?: string | undefined }
    /** Who may open a link already made, and until when: the dialog's edit mode. */
    | { readonly id: string };

interface ShareLinkAsk {
    readonly target: ShareLinkTarget;
    /** The press the panel hangs off, when one is still on screen. */
    readonly anchor: HTMLElement | undefined;
    readonly settle: (link: ShareLink | undefined) => void;
}

// allow(module-state): the one dialog on screen, asked for by any surface and drawn by the shell
const asked = shallowRef<ShareLinkAsk>();
// Read-only to the rest of the app, and shallow: a deep `readonly` would type the anchor as a frozen copy of an element.
export const shareLinkAsk = computed(() => asked.value);

/** Puts the dialog away, answering whoever asked with what it made, if anything. */
export const settleShareLink = (link?: ShareLink): void => {
    const ask = asked.value;
    asked.value = undefined;
    ask?.settle(link);
};

/**
 * Opens the Share panel on `target`, closing one already open (whose asker hears nothing was made). Given `anchor`, the
 * panel hangs off it, and a second press on the same anchor puts it away, as any popover's button does.
 */
export const askShareLink = (target: ShareLinkTarget, anchor?: HTMLElement): Promise<ShareLink | undefined> => {
    const again = anchor !== undefined && asked.value?.anchor === anchor;
    settleShareLink();
    if (again) {
        return Promise.resolve(undefined);
    }
    return new Promise((resolve) => {
        asked.value = { target, anchor, settle: resolve };
    });
};

/**
 * The Share panel on a conversation, as each menu that offers it asks (a chat's row, the board's card, the agent page's
 * menu, the chat bar): its words alone to begin with, every turn ticked, under the conversation's own name.
 */
export const askConversationShare = (conversationId: string, title: string | undefined, anchor?: HTMLElement): Promise<ShareLink | undefined> =>
    askShareLink({ source: { kind: `conversation`, conversationId, detail: `messages` }, title }, anchor);

/** Whether a chat has anything to share: this sandbox has it on record (a draft nobody sent has not, nor another box's chat). */
export const shareableChat = (agent: FleetAgent | undefined): agent is FleetAgent => agent !== undefined && !unregistered(agent.status);
