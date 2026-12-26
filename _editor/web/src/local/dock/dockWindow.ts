import { installDevStyles } from "virtual:intentic-dev-styles";
import { installUi } from "@intentic/ui";
import { installMotionRest } from "@intentic/ui/motion";
import { createApp } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { DockHost } from "../../app/environments/localHost/dockHost";
import { startAppI18n } from "../../app/i18n";
import { wearDesktopPreferences } from "../../app/preferences/desktopPreferences";
import { installDocumentAppearance } from "../../features/settings/documentAppearance";
import Dock from "./Dock.vue";
import "../../styles.css";

// INTENTIC OS'S DOCK, STARTED ON ITS OWN (the desktop app's local/dock.ts): the editor's look and its words, and the dock.

export const openDock = async (host: DockHost): Promise<void> => {
    installDevStyles();
    // Before anything reads them: the look is chosen on the editor's pages.
    wearDesktopPreferences();
    installDocumentAppearance();
    await startAppI18n();
    const app = createApp(Dock, { host });
    app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:any(.*)*`, component: { render: () => null } }] }));
    installUi(app);
    app.mount(`#app`);
    installMotionRest();
};
