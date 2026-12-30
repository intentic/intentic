import { installUi } from "@intentic/ui";
import { startI18n } from "@intentic/ui/i18n";
import { installDocumentAppearance } from "@intentic/web/appearance";
import { createApp } from "vue";
// The editor's own sheet: this page is built into the editor's copy, not into the app (vite.copy.config.ts).
import "../../../web/src/styles.css";
import type { CopySignInProps } from "./code";
import CopySignIn from "./CopySignIn.vue";

// The page a sandbox's own editor shows before anybody is signed in to it (local/copy.ts), which loads this only then.
export const openCopySignIn = async (props: CopySignInProps): Promise<void> => {
    await startI18n();
    installDocumentAppearance();
    const app = createApp(CopySignIn, { ...props });
    installUi(app);
    app.mount(`#app`);
};
