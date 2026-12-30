import { installUi } from "@intentic/ui";
import { startI18n } from "@intentic/ui/i18n";
import { installDocumentAppearance } from "@intentic/web/appearance";
import { createApp } from "vue";
// The editor's own sheet: this page is built beside the editor, not into the launcher (vite.local.config.ts).
import "../../../web/src/styles.css";
import NothingHere from "./NothingHere.vue";

// Loaded only when no sandbox on this computer can open (local/sandbox.ts).
export const openNothingHere = async (): Promise<void> => {
    await startI18n();
    installDocumentAppearance();
    const app = createApp(NothingHere);
    installUi(app);
    app.mount(`#app`);
};
