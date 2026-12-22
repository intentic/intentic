import { returned } from "@intentic/sandbox-contract/schemas/when-away";
import type { Logger } from "pino";
import type { SandboxSettingsStore } from "../../settings/settings-store.js";
import { editorVisits, peopleAtEditor } from "../../system/presence.js";

/* THE END OF "I'M LEAVING" (settings `whenAway.leftAt`, contract schemas/when-away.ts): taken out once somebody is back at
   the editor after having been gone. Until 2026-12-22 a night begun by hand ended at a morning on the clock, and nothing
   had to notice; an absence with no hour of its own ends with the person who comes back, so the sandbox watches for them.

   Gone means a minute with nobody at the editor since the owner said it. A tab reloaded, a connection dropped and taken
   up again, and the glance at another window on the way out all empty the editor for a few seconds, and none of them is
   coming back. */

export const GONE_MS = 60_000;

export interface OwnerBackDeps {
    readonly settings: Pick<SandboxSettingsStore, "patch">;
    readonly atEditor: () => readonly string[];
    // Hears every change in who is at the editor; answers the unsubscribe.
    readonly onPresence: (listener: () => void) => () => void;
    readonly failed: (error: unknown) => void;
    readonly clock?: () => number;
}

/** Watches for the owner's return for as long as the daemon runs; answers the stop. */
export const endLeavingOnReturn = ({ settings, atEditor, onPresence, failed, clock = Date.now }: OwnerBackDeps): (() => void) => {
    // Since when nobody has been at the editor. A boot counts from itself: whoever was there connects again in seconds.
    let emptySince = atEditor().length === 0 ? clock() : undefined;
    return onPresence(() => {
        if (atEditor().length === 0) {
            emptySince ??= clock();
            return;
        }
        const since = emptySince;
        const back = clock();
        emptySince = undefined;
        if (since === undefined || back - since < GONE_MS) {
            return;
        }
        // Counted from the press where that came later: said from a phone with the editor already empty.
        void settings
            .patch(({ whenAway }) => (whenAway.leftAt === undefined || back - Math.max(since, whenAway.leftAt) < GONE_MS ? {} : { whenAway: returned(whenAway) }))
            .catch(failed);
    });
};

/** The sandbox's own, on its settings and its presence. */
export const startOwnerBack = ({ sandboxSettings, logger }: { readonly sandboxSettings: SandboxSettingsStore; readonly logger: Logger }): (() => void) =>
    endLeavingOnReturn({
        settings: sandboxSettings,
        atEditor: peopleAtEditor,
        onPresence: editorVisits,
        failed: (error) => logger.warn({ err: error }, "away: the owner is back, but settings still say they left"),
    });
