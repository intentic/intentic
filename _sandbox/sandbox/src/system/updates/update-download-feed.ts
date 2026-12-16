import { startPeriodic } from "@intentic/base/async";
import type { PreparingUpdate } from "@intentic/sandbox-contract/schemas/system";
import { PREPARING_FRESH_MS, preparingUpdate, updatePreparingDocument, watchUpdateMarkers } from "./staged-update.js";

/* WHAT THE MACHINE SAYS OF THE NEXT UPDATE, PUSHED (2026-12-16, the `update-download` runtime domain). `ic` writes its
markers onto /history (staged-update.ts): a download running, one staged, one given up on; and the owner's skip and switch
sit beside them. /info reads them when asked, so an editor window heard a download start only when it next asked: the
update card re-read every half minute while an update was on offer, and every other window not at all. Every change is
pushed now, so every window hears it as it lands. A running download's marker is rewritten every few seconds with its
percent: those rewrites are pushed only when its step changes, since each push makes every window read /info, and only an
open update card draws the percent (it reads it on its own timer). A download whose `ic` was killed leaves its marker
behind, which reads as none once its heartbeat is PREPARING_FRESH_MS old: a timer armed past each heartbeat says so. */

// Past the moment a marker goes stale, so the read it fires finds it stale.
const STALE_MARGIN_MS = 1000;
// Where the directory cannot be watched: the same news, read on a timer, so a daemon that advertises the domain keeps its
// word. Half a minute, as the update card used to poll.
const UNWATCHED_POLL_MS = 30_000;

export interface UpdateDownloadFeedDeps {
    readonly historyRoot: string;
    /** Publishes the `update-download` domain. */
    readonly publish: () => void;
    readonly now?: () => number;
    readonly read?: (historyRoot: string, now: number) => Promise<PreparingUpdate | undefined>;
    readonly watch?: (historyRoot: string, changed: (name: string | undefined) => void) => (() => void) | undefined;
    readonly freshMs?: number;
    readonly unwatchedPollMs?: number;
}

/** Starts the feed; answers its stop. */
export const startUpdateDownloadFeed = (deps: UpdateDownloadFeedDeps): (() => void) => {
    const now = deps.now ?? Date.now;
    const read = deps.read ?? preparingUpdate;
    const freshMs = deps.freshMs ?? PREPARING_FRESH_MS;
    // The step the last read found a download on, or "" for none; undefined before the first read, which only learns it.
    let step: string | undefined;
    let stale: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    // Reads the download marker and publishes when a download started, moved to another step or ended.
    const look = async (): Promise<void> => {
        const said = await read(deps.historyRoot, now());
        if (stopped) {
            return;
        }
        clearTimeout(stale);
        stale = undefined;
        if (said !== undefined) {
            // allow(product-polling): one timer per heartbeat, re-armed by the next; it fires only when the heartbeats stop
            stale = setTimeout(() => void look(), Math.max(0, said.at + freshMs - now()) + STALE_MARGIN_MS);
            stale.unref();
        }
        const found = said?.phase ?? ``;
        const first = step === undefined;
        const moved = step !== found;
        step = found;
        if (moved && !first) {
            deps.publish();
        }
    };

    const unwatch = (deps.watch ?? watchUpdateMarkers)(deps.historyRoot, (name) => {
        // Every other marker's change is news whole; the download's only when its step is (`look`).
        if (name !== updatePreparingDocument.path) {
            deps.publish();
        }
        if (name === undefined || name === updatePreparingDocument.path) {
            void look();
        }
    });
    // allow(product-polling): only where /history cannot be watched, which the daemon then reads on this timer instead
    const poll = unwatch === undefined ? startPeriodic({ everyMs: deps.unwatchedPollMs ?? UNWATCHED_POLL_MS, run: look }) : undefined;
    void look();
    return () => {
        stopped = true;
        unwatch?.();
        poll?.dispose();
        clearTimeout(stale);
    };
};
