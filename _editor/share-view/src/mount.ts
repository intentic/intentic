import type { SharePayload } from "@intentic/sandbox-contract/events/transcript";
import { registerCatalog } from "@intentic/ui/i18n";
import { appCatalog } from "@intentic/web/app/i18n";
import { createApp } from "vue";
import { installShareUi } from "./boot";
import { registerShareCatalog } from "./i18n";
import type { ShareHost } from "./shareHost";
import ShareApp from "./ShareApp.vue";

/* The shared conversation mounted on an element of another page (share-viewer, which opens shared links): the same
   components and words as the published page, given a payload that page has already parsed and a host that says
   where its pictures and pages come from. The host page brings the stylesheet (this package's styles.css, or one that
   imports the same sheets) and has already started i18n. */

export type { ShareHost } from "./shareHost";

export interface MountedConversation {
    readonly unmount: () => void;
}

export const mountShareConversation = async (element: Element, payload: SharePayload, host: ShareHost): Promise<MountedConversation> => {
    // This page's words and the editor's (its chat components translate their own labels), in the reader's language.
    await Promise.all([registerShareCatalog(), registerCatalog(appCatalog)]);
    const app = createApp(ShareApp, { payload, host });
    installShareUi(app);
    app.mount(element);
    return { unmount: () => app.unmount() };
};
