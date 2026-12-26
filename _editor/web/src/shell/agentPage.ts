import { sleep, within } from "@intentic/base/async";
import { oneLine } from "@intentic/base/one-line";
import { chunksLoading } from "@intentic/ui";
import { useTheme } from "@intentic/ui/theme";
import { queryClient } from "../lib/queryPersistence";
import { THEME_ROW, type ThemeRow, themeRowLook, themeRowValue } from "../skins/themeRow";
import { useSkin } from "../skins/useSkin";
import { navigation, onNavigation } from "../workbench/navigation/navigation";
import { elementNamed, onScreen, whereabouts } from "./agentNames";
import { pageFacts } from "./agentPageFacts";

// WHEN THE PAGE IS DONE DRAWING, as the page itself knows it. Dev servers only (main.ts, with agentDevTools.ts). What
// drives the page from outside had no way to ask, so 60% of 2,933 agent scripts slept a fixed time instead, 2.9 s in the
// median, and still shot half-drawn views (12 to 26 December 2026). Settled is: the navigation over, no lazy code on its
// way, no read out that a view is waiting for its first answer to, nothing drawn as busy (`aria-busy`, which every wait of the kit's sets), fonts
// and the pictures in view loaded, no transition running, and then nothing changed for STILL_MS.
//
// On `window.intenticPage`, which `preview demo <page>` (_site/demo/scripts/pictures.mjs) and a script in any browser
// call, and under every editor_* tool.

/** Whether the page came to rest, how long that took, and what it was still waiting for when it did not. */
export interface PageSettled {
    readonly settled: boolean;
    readonly ms: number;
    readonly waitingOn: readonly string[];
}

const LOOK_EVERY_MS = 40;
// Longer than the gap between a chunk landing and what it mounts asking for the next. Requests are no sign: the app
// fetches every view's code ahead while it is idle.
const STILL_MS = 160;
// Waiting on the same things for this long is the state being shown (a read held open, the design kit's waits). Never code
// or a navigation: those end, however busy the machine.
const HELD_MS = 4_000;
// A page with nothing left to wait for that goes on changing: a run being written, a clock, a transition started over.
const MOVING_MS = 2_500;
const GIVE_UP_MS = 20_000;
const NAMED = 4;

let changedAt = 0;
let changed: Element | undefined;
let navigating = false;

/** Watches the page from here on: what it changes, and its navigations. */
export const watchPage = (): void => {
    changedAt = performance.now();
    new MutationObserver((records) => {
        changedAt = performance.now();
        const target = records.at(-1)?.target;
        changed = target instanceof Element ? target : (target?.parentElement ?? undefined);
    }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    onNavigation((router) => {
        router.beforeEach(() => {
            navigating = true;
        });
        router.afterEach(() => {
            navigating = false;
        });
        router.onError(() => {
            navigating = false;
        });
    });
};

// A busy mark counts where it is drawn; one on a `display: contents` wrapper has no box and counts by the box around it.
const drawnBusy = (element: Element): boolean => {
    let at: Element | null = element;
    while (at !== null && getComputedStyle(at).display === `contents`) {
        at = at.parentElement;
    }
    return at !== null && onScreen(at);
};

const inView = (element: Element): boolean => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
};

// Transitions and one-shot animations with an end in sight; a loop, and one a scroll drives, never ends.
const animating = (): string[] =>
    document
        .getAnimations()
        .filter((animation) => {
            const end = animation.effect?.getComputedTiming().endTime;
            return (
                animation.playState === `running` &&
                animation.timeline instanceof DocumentTimeline &&
                typeof end === `number` &&
                end - Number(animation.currentTime ?? 0) < MOVING_MS
            );
        })
        .map((animation) => {
            const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
            return `an animation${target === null ? `` : ` of ${whereabouts(target)}`}`;
        });

const arriving = (): boolean => navigating || chunksLoading() > 0;

const awaited = (): string[] => [
    ...(navigating ? [`a navigation`] : []),
    ...(chunksLoading() > 0 ? [`code still loading`] : []),
    ...[...document.querySelectorAll(`[aria-busy="true"]`)].filter(drawnBusy).map((element) => `busy: ${whereabouts(element)}`),
    ...queryClient
        .getQueryCache()
        .getAll()
        .filter((query) => query.state.status === `pending` && query.state.fetchStatus === `fetching` && query.getObserversCount() > 0)
        .map((query) => `the first answer to ${oneLine(JSON.stringify(query.queryKey), 80)}`),
    ...(document.fonts.status === `loading` ? [`fonts`] : []),
    ...[...document.images].filter((image) => !image.complete && inView(image)).map((image) => `the picture ${oneLine(image.src, 80)}`),
];

/** Resolves once the page has settled, or with what it is waiting on once that wait is plainly the state being shown. */
export const pageSettled = async (giveUp = GIVE_UP_MS): Promise<PageSettled> => {
    const began = performance.now();
    const ended = (waitingOn: readonly string[]): PageSettled => ({
        settled: waitingOn.length === 0,
        ms: Math.round(performance.now() - began),
        waitingOn: [...new Set(waitingOn)].slice(0, NAMED),
    });
    await within(navigation().isReady(), giveUp, undefined);
    let seen = changedAt;
    let looked = performance.now();
    // Each counted in looks taken, not by the clock: a thread that was blocked for a second saw no second of rest.
    let still = 0;
    let calm = 0;
    const waited = new Map<string, number>();
    // allow(product-polling): dev-only: a page drawing itself has no one event for being done, so its state is looked at until it holds, for `giveUp` at most
    for (;;) {
        const now = performance.now();
        const look = Math.min(now - looked, 2 * LOOK_EVERY_MS);
        looked = now;
        const moving = animating();
        still = changedAt === seen && moving.length === 0 ? still + look : 0;
        seen = changedAt;
        const waitingOn = awaited();
        for (const each of [...waited.keys()].filter((known) => !waitingOn.includes(known))) {
            waited.delete(each);
        }
        waitingOn.forEach((each) => waited.set(each, (waited.get(each) ?? -look) + look));
        calm = waitingOn.length === 0 ? calm + look : 0;
        if (waitingOn.length === 0 && still >= STILL_MS) {
            return ended([]);
        }
        if (calm >= MOVING_MS) {
            return ended([
                `changes that do not stop${moving[0] === undefined ? (changed === undefined ? `` : `: ${whereabouts(changed)}`) : `: ${moving[0]}`}`,
            ]);
        }
        if (waited.size > 0 && ((!arriving() && [...waited.values()].every((ms) => ms >= HELD_MS)) || now - began >= giveUp)) {
            return ended(waitingOn);
        }
        await sleep(LOOK_EVERY_MS);
    }
};

/** Goes to one of the app's own addresses as a link would, without a page load; answers the address it ended on. */
const visit = async (path: string): Promise<string> => {
    await navigation().push(path);
    return navigation().currentRoute.value.fullPath;
};

/** The look worn, what it resolved to, and what the page was still waiting for in it. */
interface LookWorn {
    readonly waitingOn: readonly string[];
    readonly look: ThemeRow;
    readonly mode: string | null;
    readonly skin: string | null;
    readonly canvas: string;
}

/** Wears `look` as the Appearance row does, live, and answers once the page has settled in it; with none, only reads. */
export const wearLook = async (look?: string): Promise<LookWorn> => {
    const { choice: schemeChoice, set: setScheme } = useTheme();
    const { skin, choice: skinChoice, setSkin } = useSkin();
    let waitingOn: readonly string[] = [];
    if (look !== undefined) {
        const row = THEME_ROW.find((each) => each === look);
        if (row === undefined) {
            throw new Error(`look is one of ${THEME_ROW.join(`, `)}, not "${look}"`);
        }
        const pair = themeRowLook(row);
        // The skin first, as the Appearance row does: pinning a skin drags the scheme dark with it.
        setSkin(pair.skin);
        setScheme(pair.scheme);
        ({ waitingOn } = await pageSettled());
    }
    const root = document.documentElement;
    return {
        waitingOn,
        look: themeRowValue(schemeChoice.value, skinChoice.value, skin.value),
        mode: root.getAttribute(`data-mode`),
        skin: root.getAttribute(`data-skin`),
        canvas: getComputedStyle(root).getPropertyValue(`--color-canvas`).trim(),
    };
};

/** The page's handle, on `window.intenticPage` in a dev build. */
const handle = { settled: pageSettled, facts: pageFacts, named: elementNamed, visit, look: wearLook };

export const installAgentPage = (): void => {
    watchPage();
    (globalThis as unknown as Record<string, unknown>)[`intenticPage`] = handle;
};
