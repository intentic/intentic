import { AppOpenSchema } from "@intentic/sandbox-contract/schemas/native-apps";
import { z } from "zod";
import { inIntenticBrowser } from "../../app/environments/presence/intenticBrowser";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { segmentOf } from "../../lib/routes/links";
import { appWindowPath } from "../../lib/routes/windowPaths";
import type { LiveTab } from "./browsersPaths";

// AN APP OF A SANDBOX AS A TAB OF INTENTIC BROWSER (2026-12-25). Under that browser's strip an app, or the desktop it is on,
// is a tab beside the web's pages and the other sandboxes, not one inside this sandbox's Browsers view: it is found where
// everything open is, and goes into a window of its own as any tab does. Anywhere else there is no such strip.

const AppWindowSchema = z.object({
    /** An installed app, which the tab opens itself (and again, as it comes back with the browser). */
    app: AppOpenSchema.shape.key.optional(),
    name: z.string().min(1).optional(),
    where: AppOpenSchema.shape.where,
    /** One of the app's commands, which the tab opens it with, once. */
    command: AppOpenSchema.shape.command,
    /** A window there is already, by the desktop's own name for it. The whole desktop with neither. */
    window: z.string().min(1).optional(),
    /** The runner whose desktop it is, where it is not the sandbox's own. */
    runner: z.string().min(1).optional(),
});

/** What such a tab shows, as its address says it (features/desktop/AppWindow.vue). */
export type AppWindow = z.infer<typeof AppWindowSchema>;

export const readAppWindow = (query: Readonly<Record<string, unknown>>): AppWindow => AppWindowSchema.safeParse(query).data ?? {};

/** Opens `shown` as a tab of the browser's strip, from the reader's own press. False where there is none. */
export const openAppOnStrip = (shown: AppWindow): boolean => {
    const sandbox = activeSandboxId.value;
    if (sandbox === undefined || !inIntenticBrowser()) {
        return false;
    }
    const said = Object.entries(shown).filter((entry): entry is [string, string] => entry[1] !== undefined);
    window.open(appWindowPath(segmentOf(sandbox), Object.fromEntries(said)), `_blank`);
    return true;
};

/** The same of a tab of the Browsers view, which is an app's or a desktop's, or is not opened there. */
export const openOnStrip = (tab: LiveTab): boolean => {
    if (tab.kind === `app`) {
        return openAppOnStrip({ window: tab.id, runner: tab.runner });
    }
    return tab.kind === `desktop` && openAppOnStrip({ runner: tab.runner });
};
