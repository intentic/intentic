import type { SandboxSummary } from "@intentic/api-contract";
import type { ScreenApps } from "@intentic/sandbox-contract/schemas/screen-apps";
import type { IconName } from "@intentic/ui";
import { computed, type ComputedRef, onScopeDispose, ref, shallowRef, watch } from "vue";
import { desktopApp } from "../../app/environments/desktop";
import { seenOnThisComputer } from "../../client/endpoint/onThisComputer";
import { probeWhereItRuns } from "../../client/endpoint/useEndpoint";
import { sandboxScopeOf } from "../../client/sandbox/scope/useSandboxScope";
import { useSandbox } from "../../client/sandbox/useSandbox";
import type { SortableLiftBox } from "../../components/sortable/sortableDrag";
import { swallowClick } from "../../lib/swallowClick";
import { startAgent } from "../../models/fleet/agentActions";
import { dockedSandbox, dockSandbox } from "../../models/home/dockedSandbox";
import { switchableSandboxes } from "../../models/sandbox/live/roster";
import { YOUR_BROWSER_KEY } from "../../workbench/browsers/browsersPaths";
import { type RailTile, railKey } from "../rail/railMemory";
import { type LauncherApp, type LauncherReading, type LauncherSandbox, mayLaunch, useOsLauncher } from "./osLauncher";
import { openSandboxSpace, opensPages, type SandboxSpot, sandboxSpotQuery } from "./osShell";

/* INTENTIC OS'S PINNED APPS (2026-12-08, the owner: "dock one of sandboxes", "keep having his personal sandbox apps").
   One of the reader's sandboxes, carried along the bar from the places on its left to its right end, is the one whose
   apps they keep at hand there: the sandbox their own browser, chat and other apps live in. The rail stays the place
   gone into, any sandbox's, and the pinned apps stay the same under every one, so they work in one sandbox with
   another's apps a press away (OsDock.vue). It took the place of the bar's apps mark, which listed every sandbox's apps
   at once. It was a dock floating at the screen's foot first, the same day, and moved into the bar: over a page a dock
   either covers the chat's composer or takes a strip across the whole width. The code and the app still call the
   pinned sandbox the docked one (`docked=` on the roster).
   Which one it is belongs to this screen (models/home/dockedSandbox.ts): a sandbox kept at hand on one machine may run
   on another, so the pick is kept in this browser, and told to the app with the roster (desktop.ts
   `announceDesktopRoster`). What is pinned depends on where that sandbox runs:
   - ON THIS COMPUTER, its apps, each started where the reader is. The app leaves a pinned sandbox's windows on the Space
     on screen rather than moving them to the sandbox's own (its shell/spaces.rs, `osDock`), and the reader is offered
     the two switches that make them feel like this computer's own: may it open windows here, and like their own apps
     (This computer's Sandbox windows card, which only the owner sets).
   - ANYWHERE ELSE, no apps: they would open on the screen of the computer it runs on.
   - Someone else's sandbox shared with the reader the same: its apps are its owner's to start.
   Wherever it runs, its mark leads (a press goes into it) and its rail's tiles follow it, each its own press into that
   page of it (`dockViewsOf`), then its apps. */

/** Where the docked sandbox runs, as far as the dock needs to know: on this computer, elsewhere, not the reader's to
 *  start apps in, or not known yet while the probe runs. */
export type DockPlace = `here` | `elsewhere` | `notYours` | `finding`;

/**
 * Where a docked sandbox runs: here once this browser has reached it on this computer's loopback port, elsewhere when the
 * platform runs it, or when the probe found it on no loopback here; and not the reader's to start apps in below
 * maintainer, wherever it runs. Pure.
 */
export const dockPlaceOf = (box: Pick<SandboxSummary, `hosted` | `tier`>, seenHere: boolean, probed: boolean): DockPlace => {
    if (!mayLaunch(box.tier)) {
        return `notYours`;
    }
    if (seenHere) {
        return `here`;
    }
    return box.hosted !== null || probed ? `elsewhere` : `finding`;
};

/* ITS BROWSER WHEREVER IT RUNS (2026-12-08, the owner: a pinned sandbox on another computer showed "no browser icon nor
   ability to install browser"). A sandbox on this computer lists its own Chromium among its apps, a window on this screen.
   One elsewhere cannot draw here, but its browser still can be had: the person's own window of its Chromium (the Browsers
   view's "Your browser"), drawn as a live picture in its Space. A sandbox here with no browser at all is offered one: a
   press asks an agent in it for the image's browser pack, which arrives with the rebuild its owner approves. */

/** What the bar offers for the pinned sandbox's browser beside its apps: its live picture, since it runs elsewhere
 *  (`streamed`); a way to add one, since it runs here with none (`add`); or nothing, its own browser among its apps or
 *  not known yet. `pages` is whether the app opens a sandbox's Browsers page (osShell.ts `opensPages`); `browser` the
 *  daemon's answer, undefined until it answers and from a daemon from before the field. Pure. */
export const dockBrowserOf = (place: DockPlace | undefined, browser: string | null | undefined, pages: boolean): `streamed` | `add` | undefined => {
    if (place === `elsewhere`) {
        return pages ? `streamed` : undefined;
    }
    return place === `here` && browser === null ? `add` : undefined;
};

/** The Browsers page a sandbox's Space opens its browser at: the person's own browser alone (`/browsers/yours`,
 *  BrowsersArea.vue), on their own window, which holds the tab a link just opened. It was `browsers`, or that window by
 *  name, until 2026-12-09: a bare `browsers` opened on whatever tab the full view had in front, a live app the editor
 *  pinned on a first visit among them, and drew the agents' windows on the same strip as the person's own. */
export const STREAMED_PAGE = `browsers/${YOUR_BROWSER_KEY}`;

/** The agent's brief behind Add a browser: the image's pack, which the owner approves, never a browser of its own
 *  installing. The brief is the agent's prompt, so it stays English whatever the reader's language. */
export const ADD_BROWSER_BRIEF =
    `The owner pressed Add a browser on Intentic OS's bar: this sandbox has no browser it can show on their screen or open their links in. ` +
    `Ask for the image's browser pack with \`environment propose browser --pack --why "a browser for the owner's screen and their links"\`, ` +
    `then tell the owner in one or two sentences that Chromium arrives with the rebuild once they approve it. Do not install a browser any other way.`;

/** A docked sandbox's apps in the dock's order, by name: every app it has, whether or not it may draw yet, so the dock
 *  shows what the setup would let start. Pure. */
export const dockAppsOf = (sandbox: LauncherSandbox, apps: readonly LauncherApp[`app`][]): LauncherApp[] =>
    apps.map((app) => ({ key: `${sandbox.id}/${app.id}`, sandbox, app })).toSorted((one, other) => one.app.name.localeCompare(other.app.name));

/** One of the pinned sandbox's rail tiles, drawn in the bar beside its mark: a press opens that page in its Space. */
export interface DockView {
    readonly key: string;
    readonly id: string;
    readonly label: string;
    readonly icon?: IconName;
    readonly spot: SandboxSpot;
}

/**
 * The pinned sandbox's rail tiles as the bar draws them (2026-12-08, the owner: it "should show all pinned main icons rail
 * icons"): the tiles its rail last kept in this browser (railMemory.ts `rememberedTiles`), in their order, each once, and
 * only those the app can be asked to open (osShell.ts `sandboxSpotQuery`, `pages` whether it opens any page). A sandbox
 * whose rail was never drawn here has none remembered, and gets `fallback`, its agents. Pure.
 */
export const dockViewsOf = (tiles: readonly RailTile[], pages: boolean, fallback: RailTile): DockView[] => {
    const seen = new Set<string>();
    const views: DockView[] = [];
    for (const tile of tiles.length === 0 ? [fallback] : tiles) {
        const page = railKey(tile.to).replace(/^\/+/u, ``);
        if (page === `` || seen.has(page)) {
            continue;
        }
        const spot: SandboxSpot = page === `agents` ? `agents` : { page };
        if (sandboxSpotQuery(spot, pages) === undefined) {
            continue;
        }
        seen.add(page);
        const view: DockView = { key: page, id: tile.id, label: tile.label, spot };
        views.push(tile.icon === undefined ? view : { ...view, icon: tile.icon });
    }
    return views;
};

/** The docked sandbox as the account lists it, while it does: a sandbox removed or no longer shared leaves the dock
 *  drawing nothing, its pick kept for when the list comes back. */
function useDockedBox(): ComputedRef<SandboxSummary | undefined> {
    const sandbox = useSandbox();
    return computed(() => {
        const id = dockedSandbox.value;
        return id === undefined ? undefined : switchableSandboxes(sandbox.sandboxes.value).find((box) => box.id === id);
    });
}

/* CARRYING A SANDBOX ALONG THE BAR TO PIN IT. The bar's tile lifts off and follows the pointer (SortableLift.vue draws
   it), the bar's right end lights where it would land, and letting go there pins it. Pointer Events, as every drag in the app: a
   press that never travels stays the tile's press. Mouse and pen only. Escape, the window losing focus or a release
   anywhere else puts it back. The tile's own menu (OsBar.vue) docks it from a keyboard. */

// Far enough that a press with a shaky hand still opens the sandbox, as every drag in the app.
const DRAG_THRESHOLD_PX = 5;
/** How far around the pinned apps a release still lands on them: a thrown pointer need not hit their edge. */
const DOCK_SLACK_PX = 32;

interface Rect {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
}

/** Whether a pointer at `x`, `y` is over the dock, `slack` around its edge included. Pure. */
export const overDock = (x: number, y: number, rect: Rect | undefined, slack: number = DOCK_SLACK_PX): boolean =>
    rect !== undefined && x >= rect.left - slack && x <= rect.right + slack && y >= rect.top - slack && y <= rect.bottom + slack;

/** The sandbox being carried, where its lifted tile is drawn, and whether letting go now would dock it. */
export interface DockCarry {
    readonly id: string;
    readonly lift: SortableLiftBox;
    readonly over: boolean;
}

// allow(module-state): the one carry under way on this screen, drawn by the bar (the lifted tile) and the pinned apps (the landing)
export const dockCarry = shallowRef<DockCarry | undefined>(undefined);

// allow(module-state): where the dock lands a carried sandbox, as the dock last registered it
let landing: () => HTMLElement | null | undefined = () => undefined;

/** The dock names the element a carried sandbox lands on, for as long as the calling scope lives. */
export const useDockLanding = (element: () => HTMLElement | null | undefined): void => {
    landing = element;
    onScopeDispose(() => {
        if (landing === element) {
            landing = () => undefined;
        }
    });
};

/** Starts carrying sandbox `id` from its tile in the bar, once the press has travelled. */
export const pressToDock = (event: PointerEvent, id: string): void => {
    if (event.pointerType === `touch` || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
        return;
    }
    const tile = event.currentTarget instanceof HTMLElement ? event.currentTarget.getBoundingClientRect() : undefined;
    if (tile === undefined) {
        return;
    }
    const origin = { x: event.clientX, y: event.clientY };
    const grab = { x: event.clientX - tile.left, y: event.clientY - tile.top };
    const listening = new AbortController();
    const { signal } = listening;
    const end = (): void => {
        listening.abort();
        dockCarry.value = undefined;
        document.documentElement.style.removeProperty(`cursor`);
    };
    const move = (moved: PointerEvent): void => {
        if (dockCarry.value === undefined && Math.hypot(moved.clientX - origin.x, moved.clientY - origin.y) < DRAG_THRESHOLD_PX) {
            return;
        }
        // Without this a press-and-drag paints a text selection across whatever it passes.
        moved.preventDefault();
        document.documentElement.style.setProperty(`cursor`, `grabbing`);
        dockCarry.value = {
            id,
            lift: { left: moved.clientX - grab.x, top: moved.clientY - grab.y, width: tile.width, height: tile.height, settling: false },
            over: overDock(moved.clientX, moved.clientY, landing()?.getBoundingClientRect()),
        };
    };
    const up = (released: PointerEvent): void => {
        const carried = dockCarry.value;
        if (carried !== undefined) {
            // The release also lands as a click on the tile it was pressed on, which would open the sandbox.
            swallowClick();
            if (overDock(released.clientX, released.clientY, landing()?.getBoundingClientRect())) {
                dockSandbox(id);
            }
        }
        end();
    };
    const key = (pressed: KeyboardEvent): void => {
        if (pressed.key === `Escape` && dockCarry.value !== undefined) {
            pressed.preventDefault();
            pressed.stopPropagation();
            end();
        }
    };
    window.addEventListener(`pointermove`, move, { signal });
    window.addEventListener(`pointerup`, up, { signal });
    window.addEventListener(`pointercancel`, end, { signal });
    // Away to another window mid-carry: the release may never be heard here.
    window.addEventListener(`blur`, end, { signal });
    window.addEventListener(`keydown`, key, { signal, capture: true });
};

/* THE DOCK'S OWN READING: where its sandbox runs, and its apps when that is here. */

// How long the apps the dock last heard stand before the pointer coming onto it asks again: an app installed a minute ago
// is there by the time the reader reaches for it, without the dock asking on a clock. A link opened in its browser
// (osLinks.ts) takes them as they stand within the same time, and asks again after it.
const ASK_AGAIN_MS = 30_000;
// How long a link waits for the dock to find out where its sandbox runs before it opens on the link card instead.
const PLACE_WAIT_MS = 5_000;

export interface OsDock {
    readonly box: ComputedRef<SandboxSummary | undefined>;
    readonly place: ComputedRef<DockPlace | undefined>;
    /** Its apps, once it has answered; empty before. */
    readonly apps: ComputedRef<readonly LauncherApp[]>;
    /** Whether it may open windows on this screen, once it has said; undefined before, or when it could not be asked. */
    readonly drawing: ComputedRef<boolean | undefined>;
    /** Its daemon has not answered yet. */
    readonly asking: ComputedRef<boolean>;
    readonly starting: ReturnType<typeof useOsLauncher>[`starting`];
    readonly failure: ReturnType<typeof useOsLauncher>[`failure`];
    /** Asks its daemon for its apps again, unless it answered a moment ago. */
    readonly askAgain: () => void;
    /** Starts one of its apps: where the reader is in an app that keeps it there, else on its Space (`current` reads the
     *  sandbox whose Space is on screen, at the press and at the end; osLauncher.ts). */
    readonly start: (entry: LauncherApp, current: () => string | undefined) => Promise<boolean>;
    /** Where its sandbox runs once the dock has found out, for a few seconds at most (still `finding` after them). */
    readonly placeKnown: () => Promise<DockPlace | undefined>;
    /** Its apps as it last said them, while that was a moment ago, else asked again; rejects when it cannot be asked,
     *  or it is not on this computer. */
    readonly screenApps: () => Promise<ScreenApps>;
    /** Opens a web page in one of its apps, a browser, as a new tab; rejects saying why it did not. */
    readonly openUrl: (app: string, url: string) => Promise<void>;
    /** What the bar offers for its browser beside its apps (`dockBrowserOf`). */
    readonly browser: ComputedRef<`streamed` | `add` | undefined>;
    /** Its browser as a live picture in its Space, at `url` in a new tab of the person's own window when given; undefined
     *  while nothing is pinned or the app cannot open a sandbox's Browsers page. Rejects saying why the tab did not open. */
    readonly openStreamed: ComputedRef<((url?: string) => Promise<void>) | undefined>;
    /** Asks an agent in it for the image's browser pack (`ADD_BROWSER_BRIEF`). */
    readonly addBrowser: () => void;
}

/** The two calls behind its streamed browser and Add a browser; a test hands in its own. */
export interface DockBrowserCalls {
    /** A new tab of the person's own window in sandbox `id`, starting the window first; answers the window's name. */
    readonly openOwnTab: (id: string, url: string) => Promise<{ readonly name: string }>;
    readonly startAgent: (id: string, brief: string) => void;
}

const dockBrowserCalls: DockBrowserCalls = {
    openOwnTab: (id, url) => sandboxScopeOf(id).rpc.system.openBrowser({ url }),
    startAgent: (id, brief) => void startAgent(brief, undefined, undefined, { box: id }),
};

/** Where the pinned sandbox runs once the dock has found out, for `PLACE_WAIT_MS` at most (still `finding` after them). */
const placeKnownOf = (place: ComputedRef<DockPlace | undefined>): Promise<DockPlace | undefined> => {
    if (place.value !== `finding`) {
        return Promise.resolve(place.value);
    }
    return new Promise((resolve) => {
        const stop = watch(place, (now) => {
            if (now !== `finding`) {
                clearTimeout(timer);
                stop();
                resolve(now);
            }
        });
        // allow(product-polling): one deadline on one wait, never repeated
        const timer = setTimeout(() => {
            stop();
            resolve(place.value);
        }, PLACE_WAIT_MS);
    });
};

/** The pinned sandbox's browser beside its apps: what the bar offers for it, its live picture, and Add a browser. */
function useDockBrowser(
    box: ComputedRef<SandboxSummary | undefined>,
    place: ComputedRef<DockPlace | undefined>,
    reading: ComputedRef<LauncherReading | undefined>,
    calls: DockBrowserCalls,
): Pick<OsDock, `browser` | `openStreamed` | `addBrowser`> {
    // allow(compat-untagged): `browser` ships after v1.443.0, in a release not yet tagged to name here
    const browser = computed(() =>
        dockBrowserOf(place.value, reading.value?.state === `answered` ? reading.value.answer.browser : undefined, opensPages()),
    );
    const openStreamed = computed(() => {
        const id = box.value?.id;
        if (id === undefined || !opensPages()) {
            return undefined;
        }
        return async (url?: string): Promise<void> => {
            if (url !== undefined) {
                await calls.openOwnTab(id, url);
            }
            openSandboxSpace(id, { page: STREAMED_PAGE });
        };
    });
    const addBrowser = (): void => {
        if (box.value !== undefined) {
            calls.startAgent(box.value.id, ADD_BROWSER_BRIEF);
        }
    };
    return { browser, openStreamed, addBrowser };
}

/** The dock's state for as long as the calling scope lives: where its sandbox runs, found out once, and its apps. */
export function useOsDock(calls: DockBrowserCalls = dockBrowserCalls): OsDock {
    const box = useDockedBox();
    const probed = ref<ReadonlySet<string>>(new Set());
    const place = computed(() =>
        box.value === undefined ? undefined : dockPlaceOf(box.value, seenOnThisComputer(box.value.id), probed.value.has(box.value.id)),
    );
    // Asked once per sandbox while this dock lives: the answer is remembered (onThisComputer.ts), and a sandbox found
    // nowhere here is offered as one elsewhere rather than asked about again.
    watch(
        place,
        (now) => {
            const found = box.value;
            if (now !== `finding` || found === undefined) {
                return;
            }
            void probeWhereItRuns(found).finally(() => {
                probed.value = new Set(probed.value).add(found.id);
            });
        },
        { immediate: true },
    );

    const launcher = useOsLauncher();
    const sandbox = computed<LauncherSandbox | undefined>(() =>
        box.value === undefined || place.value !== `here` ? undefined : { id: box.value.id, name: box.value.name, image: box.value.image ?? null },
    );
    const reading = computed(() => (sandbox.value === undefined ? undefined : launcher.readings.value.get(sandbox.value.id)));
    const apps = computed(() =>
        sandbox.value === undefined || reading.value?.state !== `answered` ? [] : dockAppsOf(sandbox.value, reading.value.answer.apps),
    );
    const drawing = computed(() => (reading.value?.state === `answered` ? reading.value.answer.drawing : undefined));
    const asking = computed(() => sandbox.value !== undefined && (reading.value === undefined || reading.value.state === `asking`));

    let askedAt = Number.NEGATIVE_INFINITY;
    const ask = (): void => {
        if (sandbox.value === undefined) {
            return;
        }
        askedAt = Date.now();
        launcher.refresh([sandbox.value]);
    };
    watch(() => sandbox.value?.id, ask, { immediate: true });
    const askAgain = (): void => {
        if (Date.now() - askedAt >= ASK_AGAIN_MS) {
            ask();
        }
    };

    const screenApps = async (): Promise<ScreenApps> => {
        const here = sandbox.value;
        if (here === undefined) {
            throw new Error(`the docked sandbox is not on this computer`);
        }
        const known = reading.value;
        if (known?.state === `answered` && Date.now() - askedAt < ASK_AGAIN_MS) {
            return known.answer;
        }
        askedAt = Date.now();
        return launcher.read(here);
    };
    const openUrl = async (app: string, url: string): Promise<void> => {
        const here = sandbox.value;
        if (here === undefined) {
            throw new Error(`the docked sandbox is not on this computer`);
        }
        await launcher.openUrl(here.id, app, url);
    };

    // An app from before moves the sandbox's windows to its Space, so a start follows them there.
    const staysHere = desktopApp()?.osDock === true;
    const start = (entry: LauncherApp, current: () => string | undefined): Promise<boolean> =>
        launcher.launch(entry, staysHere ? () => entry.sandbox.id : current);

    return {
        box,
        place,
        apps,
        drawing,
        asking,
        starting: launcher.starting,
        failure: launcher.failure,
        askAgain,
        start,
        placeKnown: () => placeKnownOf(place),
        screenApps,
        openUrl,
        ...useDockBrowser(box, place, reading, calls),
    };
}
