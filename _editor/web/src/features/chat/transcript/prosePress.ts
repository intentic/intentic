import { browserOwnsClick, parseLoopbackLink } from "@intentic/ui";
import { copyCodeFromEvent } from "@intentic/ui/markdown";
import { runnerOf } from "../../../models/placement/runnerPlacement";
import { openLoopbackPreview } from "../../../models/terminal/portPreview";
import { openFileRefFromEvent } from "../../../models/workspace/files/openFileRef";
import { openClaimedLinkFromEvent } from "../../../workbench/side/sideLinks";

/**
 * A press inside rendered words (v-html, so one delegated listener): a copy button, a file, a link a side view claims, or
 * a `localhost` address, which names the loopback of wherever `conversationId` runs.
 */
export const pressProse = (event: MouseEvent, conversationId: string): void => {
    copyCodeFromEvent(event);
    openFileRefFromEvent(event);
    openClaimedLinkFromEvent(event);
    // What no side view claimed, and no modified click (the browser's own), falls to the loopback rule below.
    if (event.defaultPrevented || event.button !== 0 || browserOwnsClick(event)) {
        return;
    }
    // A `localhost` link an agent wrote names the sandbox's own loopback, dead from here: opened through the sandbox's
    // forwarded port instead, as the terminal does: the runner's, for a conversation that runs on one.
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>(`a[href]`) : null;
    const local = link === null ? undefined : parseLoopbackLink(link.href);
    if (local !== undefined) {
        event.preventDefault();
        openLoopbackPreview(local, runnerOf(conversationId));
    }
};
