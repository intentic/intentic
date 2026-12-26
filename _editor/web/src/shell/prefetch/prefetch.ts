import { useDevice } from "@intentic/ui";
import { pageSettled } from "../../app/perf/pageOpen";
import { type ViewLoader, viewLoaders } from "../../components/asyncView";

// Fetches every registered view chunk in the background once the shell is idle, so a redeploy's
// stale-chunk reload (staleChunk.ts) stays rare. Sequential, not parallel: background work must not
// compete with the current view's own requests. Failures are swallowed; the click path recovers its own.

/** What the walk fetches besides the views registered with it (asyncView.ts), asked for again at every step. */
export interface WalkedChunks {
    /** Ahead of the rest on a desktop, and after it on a phone, whose next tap is a card: what the rail's icons open. */
    readonly rail?: () => readonly ViewLoader[];
    /** After the views, on a desktop: the sections inside the hubs read so far, which join as their hub is (lazySection.ts). */
    readonly sections?: () => readonly ViewLoader[];
    /** Last: chunks that are no view (a dialog's run, say). */
    readonly extra?: readonly ViewLoader[];
}

// allow(module-state): the window's one walk, and what it has asked for
let walking = false;
// Every loader the walk has asked for, whether or not it landed: a dead one is the click path's.
const seen = new Set<ViewLoader[`load`]>();

// The walk's order: what the rail opens and then route order on a desktop. A phone takes the views its next tap opens
// first (an agent's page, the menu) and never the ones it cannot draw (asyncView's `mobile`): each is a chunk fetched over
// a phone's connection and then evaluated on its CPU, and the walk ran the whole table, preview and full-screen chat
// included, before the page a card opens.
const prefetchOrder = (loaders: readonly ViewLoader[], rail: readonly ViewLoader[], mobile: boolean): readonly ViewLoader[] =>
    mobile
        ? [...loaders.filter((loader) => loader.mobile === `first`), ...loaders.filter((loader) => loader.mobile === undefined), ...rail]
        : [...rail, ...loaders];

// Safari lacks requestIdleCallback; a timeout keeps the fallback off the critical path: the first one long enough for the
// mounting view's own requests, the ones between views a yield.
const IDLE_TIMEOUT_MS = 10_000;
const FIRST_FALLBACK_MS = 1_500;
const NEXT_FALLBACK_MS = 100;

const whenIdle = (fallbackMs: number): Promise<void> =>
    new Promise((resolve) => {
        if (`requestIdleCallback` in globalThis) {
            requestIdleCallback(() => resolve(), { timeout: IDLE_TIMEOUT_MS });
        } else {
            setTimeout(resolve, fallbackMs);
        }
    });

// THE CODE FACE COMES BEFORE THE FIRST PRESS THAT NEEDS IT. A face is fetched when something first asks for it, and the
// moment it lands every line on the page is laid out again: opening the first view that draws a path or a command cost
// 60-90ms of layout on top of the view, and its words changed shape under the reader (2026-12-22). Asked for while the
// page is idle, it is there already. The prose face needs none of this: the page asks for it as it opens (index.html).
const CODE_FACE = `1em "JetBrains Mono"`;
const warmCodeFace = async (): Promise<void> => {
    if (`fonts` in document) {
        await document.fonts.load(CODE_FACE);
    }
};

// ONE VIEW PER IDLE MOMENT, not the whole table in one go. Each view's chunk is evaluated when it lands, and right after
// a reload the walk used to take the first idle moment and keep it: a dev server answered ~1,000 module requests for it
// in the seconds the reader was starting to work, and production evaluated chunk after chunk on the same thread their
// first presses ran on. Every view is still warmed, so a later navigation is as quick as before.
// Chunks that are not views (a dialog's run, say) follow the views, one idle moment each like them.
const walk = async ({ rail = () => [], sections = () => [], extra = [] }: WalkedChunks): Promise<void> => {
    let fallbackMs = FIRST_FALLBACK_MS;
    // Re-read on each step so nested asyncViews registered when a view evaluates (WorkspaceDesktop) join the walk too.
    const nextLoader = (): ViewLoader | undefined => {
        const mobile = useDevice().mobile.value;
        return [...prefetchOrder(viewLoaders, rail(), mobile), ...(mobile ? [] : sections()), ...extra].find((loader) => !seen.has(loader.load));
    };
    for (let loader = nextLoader(); loader !== undefined; loader = nextLoader()) {
        seen.add(loader.load);
        await whenIdle(fallbackMs);
        // A page just pressed for is idle too, while it waits for its data (app/perf/pageOpen.ts).
        await pageSettled();
        fallbackMs = NEXT_FALLBACK_MS;
        try {
            await loader.load();
        } catch {
            // Background work; the click path surfaces and recovers its own failures.
        }
    }
};

/**
 * Starts the walk, or goes on with it where something it has not asked for has turned up since: an extension's views
 * register when the sandbox has listed it, long after the walk of the app's own is over. Nothing is asked for twice.
 */
export const prefetchViewsAtIdle = (chunks: WalkedChunks = {}): void => {
    // The shell remounts on breakpoint crossings; the walk must not restart with it.
    if (walking) {
        return;
    }
    if (seen.size === 0) {
        void whenIdle(FIRST_FALLBACK_MS)
            .then(warmCodeFace)
            .catch(() => {
                // not to be had now: whatever draws in it asks again, and the system's own stands in until then.
            });
    }
    walking = true;
    void walk(chunks).finally(() => {
        walking = false;
    });
};
