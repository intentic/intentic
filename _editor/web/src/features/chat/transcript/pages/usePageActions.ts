import type { Page } from "@intentic/sandbox-contract/events/requests";
import { askShareLink } from "../../../../models/share-links/shareLinkAsk";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { focusComposer } from "../../../../models/conversations/tabs/useChat-tabs";
import { useChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { setHtmlPreviewed } from "../../../../models/workspace/viewers/htmlPreviewed";

// What a reader can do with a page the agent showed, beyond using it: open it full size in the file viewer, share it
// (the one Share dialog, Live from `public/` or a Snapshot), and take the words a button on it offered into the composer.

export const usePageActions = (page: () => Page) => {
    const { conversation } = usePaneView();
    const surface = useChatSurface();

    // A page's "Build this one" lands in the composer, never sent on the page's say-so: the reader presses Send.
    const message = (text: string): void => {
        const draft = conversation.value.draft.value.trim();
        conversation.value.draft.value = draft === `` ? text : `${draft}\n\n${text}`;
        focusComposer();
    };

    // Full size in the file viewer, rendered rather than as source.
    const expand = (): void => {
        setHtmlPreviewed(page().path, true);
        surface.openFile?.(page().path);
    };

    // Hangs off the press, as every Share on screen does; headed with the page's own title rather than its file's name.
    const share = (event: MouseEvent): void => {
        const pressed = event.currentTarget;
        void askShareLink({ source: { kind: `file`, path: page().path }, title: page().title }, pressed instanceof HTMLElement ? pressed : undefined);
    };

    return {
        message,
        expand,
        canExpand: surface.openFile !== undefined,
        share,
    };
};
