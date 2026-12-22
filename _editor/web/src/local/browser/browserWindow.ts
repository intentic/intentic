import { installDevStyles } from "virtual:intentic-dev-styles";
import { installUi } from "@intentic/ui";
import { installMotionRest, setDeveloperBuild } from "@intentic/ui/motion";
import { createApp } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { installDesktopFullscreen } from "../../app/environments/desktop";
import type { LocalBrowserHost } from "../../app/environments/localHost";
import { startAppI18n } from "../../app/i18n";
import { installDocumentAppearance } from "../../features/settings/documentAppearance";
import { installTextZoom } from "../../workbench/window/textZoom";
import BrowserWindow from "./BrowserWindow.vue";
import "../../styles.css";

// INTENTIC BROWSER, STARTED ON ITS OWN (the desktop app's local/browser.ts): the editor's look, its words and the browser's
// page, and none of what a sandbox or a folder needs, so a link from another program is on screen without waiting for either.

export const openBrowserWindow = async (host: LocalBrowserHost): Promise<void> => {
    installDevStyles();
    installDocumentAppearance();
    installTextZoom();
    setDeveloperBuild(import.meta.env.DEV);
    installDesktopFullscreen();
    await startAppI18n();
    const app = createApp(BrowserWindow, { host });
    // One screen, for the window's buttons to read a route from (WindowControls.vue).
    app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:any(.*)*`, component: { render: () => null } }] }));
    installUi(app);
    app.mount(`#app`);
    installMotionRest();
};
