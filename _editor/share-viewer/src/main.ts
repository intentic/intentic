import Icon from "@intentic/ui/icon";
import { installI18n, startI18n } from "@intentic/ui/i18n";
import { vTooltip } from "@intentic/ui/src/lib/tooltip.js";
import { createApp } from "vue";
import { config } from "zod";
import { registerViewerCatalog } from "./i18n";
import { followColourScheme } from "./scheme";
import "./styles.css";

/* The viewer's boot. Nothing here reads or writes storage: the link's key comes from the address bar each time. */

followColourScheme();

// Configure Zod before loading the viewer's schemas. Even its caught Function() probe reports a CSP violation.
config({ jitless: true });

// The browser's language, fetched before mount so the page never paints twice.
const [{ default: ViewerApp }] = await Promise.all([import("./ViewerApp.vue"), registerViewerCatalog()]);
await startI18n();

const app = createApp(ViewerApp);
// Only what the page draws with: `<Icon>` draws its own SVG paths, `v-tooltip` is the kit's.
app.component(`Icon`, Icon);
app.directive(`tooltip`, vTooltip);
installI18n(app);
app.mount(`#app`);
