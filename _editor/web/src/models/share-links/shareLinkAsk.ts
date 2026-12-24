import type { ShareLink } from "@intentic/sandbox-contract/schemas/share-link";
import { computed, shallowRef } from "vue";
import { unregistered } from "../agent-status/agentStatus-standing";
import type { FleetAgent } from "../fleet/useAgents-fleet";
import type { ShareSource } from "./shareHow";

// The app's one Share dialog, asked for from wherever a file, a folder, a conversation, a chat's page or a running app is
// (an answer's file chips and pages, the file tree's menu, an open file's bar, a chat's menu, an app's Share, the preview
// extension's list through `api.shareLinks`) and drawn once by the shell (features/share-links/ShareLinkHost.vue). It asks
// what, then how: Live from this sandbox, or a Snapshot that opens while it is off (shareHow.ts). Each ask answers the
// shared link the dialog closed on, or nothing (a copy in `public/` or a forwarded port has no link record to hand back).
// An ask made by a press on screen hands over what was pressed, and the panel hangs off it; one with nothing left to
// point at (a menu that has closed, an extension) gets the centred dialog.

export type ShareLinkTarget =
    /** A new share of `source`, headed `title` (a conversation's or app's name; a path's own name when absent). */
    | { readonly source: ShareSource; readonly title?: string | undefined }
    /** Who may open a link already made, and until when: the dialog's edit mode. */
    | { readonly id: string };

export interface ShareLinkAsk {
    readonly target: ShareLinkTarget;
    /** The press the panel hangs off, when one is still on screen. */
    readonly anchor: HTMLElement | undefined;
    readonly settle: (link: ShareLink | undefined) => void;
}

// allow(module-state): the one dialog on screen, asked for by any surface and drawn by the shell
const asked = shallowRef<ShareLinkAsk>();
// Read-only to the rest of the app, and shallow: a deep `readonly` would type the anchor as a frozen copy of an element.
export const shareLinkAsk = computed(() => asked.value);

// A PRESS ANSWERS ITS ASK, NOT THE DIALOG (2026-12-16). Create and Save are ledger runs that outlive the dialog: closed
// while one is still in the air, the asker (an extension's `shareLinks.open`) is answered by the run's end rather than
// by the close, which knew of no link yet. Save's end also puts the dialog away, if it is still the one up.
// allow(module-state): the asks a run still in the air will answer, put away from the screen or not
const awaiting = new WeakSet<ShareLinkAsk>();

/** Puts the dialog away, answering whoever asked with what it made, if anything; or, with nothing made and a press still in the air, leaves the answer to that press. */
export const settleShareLink = (link?: ShareLink): void => {
    const ask = asked.value;
    asked.value = undefined;
    if (ask !== undefined && (link !== undefined || !awaiting.has(ask))) {
        awaiting.delete(ask);
        ask.settle(link);
    }
};

/** A press on `ask` went into the air: until `answerShareLink`, closing the dialog does not answer its asker. */
export const awaitShareLink = (ask: ShareLinkAsk | undefined): void => {
    if (ask !== undefined) {
        awaiting.add(ask);
    }
};

/**
 * The press on `ask` came down with `link` (undefined: it failed, or made nothing). Its asker hears it if the dialog was
 * put away meanwhile; on screen, a saved link (`closes`) puts the dialog away with it, and anything else leaves it up.
 */
export const answerShareLink = (ask: ShareLinkAsk | undefined, link: ShareLink | undefined, closes: boolean): void => {
    if (ask === undefined || !awaiting.delete(ask)) {
        return;
    }
    if (asked.value !== ask) {
        ask.settle(link);
    } else if (closes && link !== undefined) {
        asked.value = undefined;
        ask.settle(link);
    }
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

/**
 * The Share panel on a running app: THE call site every app's Share goes through (the Apps view, a live app's tab). Give
 * `url` where the app already has its outside address (a panel's preview), `port` (and `runner`, for a runner's own port)
 * where forwarding gives it one. An app is shared Live only: the dialog forwards it, hands over its address, and stops it.
 */
export const askAppShare = (
    app: { readonly title: string; readonly url?: string | undefined; readonly port?: number | undefined; readonly runner?: string | undefined },
    anchor?: HTMLElement,
): Promise<void> =>
    askShareLink({ source: { kind: `app`, port: app.port, runner: app.runner, url: app.url }, title: app.title }, anchor).then(() => undefined);
