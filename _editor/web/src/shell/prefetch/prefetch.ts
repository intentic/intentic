import { useDevice } from "@intentic/ui";
import { watch } from "vue";
import { pageSettled } from "../../app/perf/pageOpen";
import { type ViewLoader, viewLoaders } from "../../components/asyncView";
import { onScreen } from "../../workbench/window/onScreen";

// Fetches the code of what is likely opened next in the background once the shell is idle, so it opens at once.
// Sequential, not parallel: background work must not compete with the current view's own requests. Failures are
// swallowed; the click path recovers its own.
//
// ON A DESKTOP THAT IS WHAT THE RAIL OPENS AND AN AGENT'S PAGE, and nothing past it (2026-12-27). It was every view, every
// section of every hub and the Add sandbox dialog, evaluated in every window: a third of the app's code, which nobody in
// most windows opened, held for as long as the window stood, and walked through again by V8 when DevTools attached. Their
// files need none of it: the service worker keeps every view's without running it (warmOfflineCopy), which is also what
// keeps a redeploy's stale-chunk reload (staleChunk.ts) rare. And each is asked for before it is pressed anyway: by the
// pointer that rests on its door (doorWarmth.ts), or by the hub once it has opened (useSectionWarmup).

/** What the walk fetches besides the views registered for a phone (asyncView.ts), asked for again at every step. */
export interface WalkedChunks {
    /** The whole walk on a desktop, and after the views on a phone, whose next tap is a card: what is one click away. */
    readonly near?: () => readonly ViewLoader[];
    /** Last, on a phone: chunks that are no view (a dialog's run, say), which a desktop's pointer asks for as it rests. */
    readonly extra?: readonly ViewLoader[];
}

// allow(module-state): the window's one walk, and what it has asked for
let walking = false;
// Every loader the walk has asked for, whether or not it landed: a dead one is the click path's.
const seen = new Set<ViewLoader[`load`]>();

// A phone has no pointer to rest on a door, so it takes the views too: the ones its next tap opens first (an agent's page,
// the menu) and never the ones it cannot draw (asyncView's `mobile`), each being a chunk fetched over a phone's connection
// and then evaluated on its CPU.
const phoneOrder = (loaders: readonly ViewLoader[]): readonly ViewLoader[] => [
    ...loaders.filter((loader) => loader.mobile === `first`),
    ...loaders.filter((loader) => loader.mobile === undefined),
];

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

// A window out of sight fetches nothing: the walk stops where it is, and goes on once the window is shown.
const whenShown = (): Promise<void> =>
    new Promise((resolve) => {
        if (onScreen.value) {
            resolve();
            return;
        }
        const stop = watch(
            onScreen,
            () => {
                stop();
                resolve();
            },
            { flush: `sync` },
        );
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

// ONE VIEW PER IDLE MOMENT, not all of them in one go. Each view's chunk is evaluated when it lands, and right after a
// reload the walk used to take the first idle moment and keep it: a dev server answered ~1,000 module requests for it in
// the seconds the reader was starting to work, and production evaluated chunk after chunk on the same thread their first
// presses ran on.
const walk = async ({ near = () => [], extra = [] }: WalkedChunks): Promise<void> => {
    let fallbackMs = FIRST_FALLBACK_MS;
    // Re-read on each step, so an extension's view that has registered since, or a view another registers as it
    // evaluates, joins the walk too.
    const nextLoader = (): ViewLoader | undefined =>
        (useDevice().mobile.value ? [...phoneOrder(viewLoaders), ...near(), ...extra] : near()).find((loader) => !seen.has(loader.load));
    for (let loader = nextLoader(); loader !== undefined; loader = nextLoader()) {
        seen.add(loader.load);
        await whenIdle(fallbackMs);
        // A page just pressed for is idle too, while it waits for its data (app/perf/pageOpen.ts).
        await pageSettled();
        await whenShown();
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
