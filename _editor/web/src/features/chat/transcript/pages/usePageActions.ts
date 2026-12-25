import { useDevice } from "@intentic/ui";
import { useRouter } from "vue-router";
import { agentPagePath } from "../../../../lib/routes/phoneScreens";
import type { Page } from "@intentic/sandbox-contract/events/requests";
import { askShareLink } from "../../../../models/share-links/shareLinkAsk";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { focusComposer } from "../../../../models/conversations/tabs/useChat-tabs";
import { useChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { setHtmlPreviewed } from "../../../../models/workspace/viewers/htmlPreviewed";

// What a reader can do with a page the agent showed, beyond using it: open it full size in the file viewer (one made of
// parts in a tab of its own, where they are drawn too), share it
// (the one Share dialog, Live from `public/` or a Snapshot), and take the words a button on it offered into the composer.

export const usePageActions = (page: () => Page) => {
    const { conversation } = usePaneView();
    const surface = useChatSurface();
    const { mobile } = useDevice();
    const router = useRouter();

    // A page's "Build this one" lands in the composer, never sent on the page's say-so: the reader presses Send.
    const message = (text: string): void => {
        const draft = conversation.value.draft.value.trim();
        conversation.value.draft.value = draft === `` ? text : `${draft}\n\n${text}`;
        focusComposer();
    };

    // Full size in the file viewer, rendered rather than as source. A document has a screen of its own: a tab, or on a
    // phone, which has none, the next screen.
    const expand = (): void => {
        if (page().document === true) {
            const address = agentPagePath(conversation.value.conversationId, page().id);
            if (mobile.value && surface.navigate !== undefined) {
                surface.navigate(address);
            } else {
                window.open(router.resolve(address).href, `_blank`, `noopener`);
            }
            return;
        }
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
