import { installDevStyles } from "virtual:intentic-dev-styles";
import { installUi } from "@intentic/ui";
import { installMotionRest, setDeveloperBuild } from "@intentic/ui/motion";
import { createApp } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { installDesktopFullscreen } from "../../app/environments/desktop";
import type { LocalBrowserHost } from "../../app/environments/localHost";
import { drawsOsBar } from "../../app/environments/osScreen";
import { startAppI18n } from "../../app/i18n";
import { installDocumentAppearance } from "../../features/settings/documentAppearance";
import DockCarrier from "../dock/DockCarrier.vue";
import OsBarEnd from "../../shell/os/OsBarEnd.vue";
import { installTextZoom } from "../../workbench/window/textZoom";
import BrowserWindow from "./BrowserWindow.vue";
import { SYSTEM_DOCK } from "./newTab/systemDock";
import { SYSTEM_END } from "./strip/systemEnd";
import "../../styles.css";

// INTENTIC BROWSER, STARTED ON ITS OWN (the desktop app's local/browser.ts): the editor's look, its words and the browser's
// page, and none of what a sandbox or a folder needs, so a link from another program is on screen without waiting for either.
// On Intentic OS it is what the computer starts with, and its strip the bar of the screen, which ends in the system's signs.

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
    if (drawsOsBar()) {
        app.provide(SYSTEM_END, OsBarEnd);
        app.provide(SYSTEM_DOCK, DockCarrier);
    }
    installUi(app);
    app.mount(`#app`);
    installMotionRest();
};
