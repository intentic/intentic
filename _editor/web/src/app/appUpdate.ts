import { usePoll } from "@intentic/ui/async";
import { noteReload } from "@intentic/ui/reload-reason";
import { computed, effectScope, type EffectScope, getCurrentScope, onScopeDispose, ref, type ComputedRef, type Ref } from "vue";
import { DESKTOP_UPDATE_EVENT, DESKTOP_UPDATE_LINK, desktopApp, openDesktopLink, type DesktopUpdateEvent } from "./environments/desktop";
import { localFace } from "./environments/local";
import { buildId } from "./buildEpoch";

// One offer merges two causes, a stale tab (the deploy moved) and a stale desktop app (a build finished
// downloading), so they can't become two contradicting banners. The app is almost never reloaded (the desktop
// window hides on close instead of closing), so staying current depends on this file. It only ever offers:
// reloading mid-draft is worse than a stale build, and the one auto-install is on quit, inside the desktop app. A
// dismissal lasts only until the next build ships.

/** How often to ask what is deployed. Long: the answer only matters when the user next has a natural pause. */
const POLL_EVERY_MS = 15 * 60 * 1000;

// A tab back from the background is the most likely to be stale, but not worth rechecking on every alt-tab.
const RECHECK_ON_FOCUS_AFTER_MS = 2 * 60 * 1000;

export type AppUpdate =
    // A downloaded, verified build in the desktop app; taking it restarts the app (which also reloads this page), so
    // it supersedes `web` rather than stacking with it.
    | { readonly kind: "app"; readonly version: string }
    /* A newer web build is deployed. Taking it is a reload of this tab. */
    | { readonly kind: "web" }
    /* A lazy chunk of the build this page is already running never arrived. Not an update, and the reload is a repair
       rather than a pick-up, but the same one click fixes it. */
    | { readonly kind: "incomplete" };

// allow(module-state): a newer build of this app
const available = ref<AppUpdate | undefined>(undefined);
// allow(module-state): which newer build the reader waved away
const dismissed = ref<string | undefined>(undefined);

/** What identifies "this offer", so a dismissal covers exactly it and not the next one. */
const offerKey = (update: AppUpdate): string => (update.kind === `app` ? `app:${update.version}` : update.kind);

// One poller per document, however many components ask; module-level so two callers can't disagree about whether
// there's an update.
let started = false;
// Whether this document asks at all (a local window does not), and whose word on being on screen it asks by.
let watches = false;
let shownSource: Readonly<Ref<boolean>> | undefined;
let lastPoll = 0;

// What's deployed, per `build.json` (emitted beside the bundle by vite.shared.ts's buildStamp, under the build's own
// base, so the demo at `/demo/` asks its own), fetched past every cache. Every failure reads as silently "no
// information" — offline, mid-deploy, or predating the stamp must never show a banner.
const deployedBuild = async (): Promise<string | undefined> => {
    try {
        const response = await fetch(`${import.meta.env.BASE_URL}build.json`, { cache: `no-store`, credentials: `omit` });
        if (!response.ok) {
            return undefined;
        }
        const body = (await response.json()) as { buildId?: unknown };
        return typeof body.buildId === `string` && body.buildId !== `` ? body.buildId : undefined;
    } catch {
        return undefined;
    }
};

// Pure identity check, kept apart from the fetch: a dev build reports `dev` on both sides (never triggers), and
// "different" rather than "newer" catches a rollback too, a just-pulled version is exactly as stale as an old one.
export const isStaleBuild = (running: string, deployed: string | undefined): boolean =>
    deployed !== undefined && running !== `dev` && deployed !== `dev` && deployed !== running;

const poll = async (): Promise<void> => {
    lastPoll = Date.now();
    // The desktop update wins: taking it restarts the app, which reloads this page anyway, so `web` would be a second
    // offer for the same restart.
    if (available.value?.kind === `app`) {
        return;
    }
    if (isStaleBuild(buildId(), await deployedBuild())) {
        available.value = { kind: `web` };
    }
};

/**
 * A lazily-imported piece of this page's own bundle that could not be fetched — a grammar, a viewer, a diagram. A
 * browser remembers a module whose fetch failed for the life of the document and will not ask for it again, so
 * whatever needed it stays blank however many times the user reopens the file: a reload is the only repair, and this
 * is the one place that offers one.
 */
export const reportIncompleteBundle = (): void => {
    // A real update already asks for the same click, for a reason the user can act on: don't talk over it.
    available.value ??= { kind: `incomplete` };
};

/**
 * Start watching, once per document. Idempotent, so every mount can call it without coordinating. A local window (the
 * desktop app's window on a folder, app/environments/local.ts) watches for neither kind of update: its bundle ships
 * inside the app, the app refuses a restart asked from it, and the tray and the app's Home already say when there is
 * one. A missing chunk is still its own to repair (reportIncompleteBundle).
 */
const watchForUpdates = (shown: Readonly<Ref<boolean>> | undefined): void => {
    if (started) {
        return;
    }
    started = true;
    if (localFace() !== undefined) {
        return;
    }

    // The desktop app's answer, in both orderings: injected at load if the download finished first, dispatched as an
    // event if this page was already open.
    const alreadyDownloaded = desktopApp()?.update;
    if (alreadyDownloaded !== undefined && alreadyDownloaded !== null && alreadyDownloaded !== ``) {
        available.value = { kind: `app`, version: alreadyDownloaded };
    }
    window.addEventListener(DESKTOP_UPDATE_EVENT, (event) => {
        const version = (event as CustomEvent<DesktopUpdateEvent>).detail?.version;
        if (typeof version === `string` && version !== ``) {
            available.value = { kind: `app`, version };
        }
    });

    watches = true;
    shownSource = shown;
};

// An offer the next answer cannot change: the app's own download, or a deploy that moved (any later one is the same
// reload). An incomplete bundle is not one, since a deploy can still move under it.
const offerSettled = (): boolean => available.value?.kind === `app` || available.value?.kind === `web`;

// The clock that asks what is deployed, held by the scopes that read the offer and stopped with the last of them (a
// caller outside any scope holds it for the document's life), and stopped once the offer is settled. Out of sight it
// waits; the window coming back asks at once unless it asked within the last couple of minutes.
let holders = 0;
let clock: EffectScope | undefined;

const startClock = (): void => {
    if (clock !== undefined || offerSettled()) {
        return;
    }
    // Detached: the scope that started it is only one of its holders.
    clock = effectScope(true);
    clock.run(() =>
        // allow(product-polling): what is deployed lives on the platform, which pushes nothing to a page; every 15 minutes, paused out of sight, asked at once on return
        usePoll({
            everyMs: POLL_EVERY_MS,
            visible: shownSource,
            check: async () => {
                if (Date.now() - lastPoll > RECHECK_ON_FOCUS_AFTER_MS) {
                    await poll();
                }
                return offerSettled();
            },
        }).start(),
    );
};

const stopClock = (): void => {
    clock?.stop();
    clock = undefined;
};

const holdClock = (): void => {
    if (!watches) {
        return;
    }
    holders += 1;
    startClock();
    if (getCurrentScope() !== undefined) {
        onScopeDispose(() => {
            holders -= 1;
            if (holders === 0) {
                stopClock();
            }
        });
    }
};

export interface AppUpdateOffer {
    /** The offer to show, or undefined when there is nothing to say — including after it has been dismissed. */
    readonly offer: ComputedRef<AppUpdate | undefined>;
    /** Take it: a restart in the app, a reload in a browser. Neither returns. */
    readonly take: () => void;
    readonly dismiss: () => void;
}

// Derived, not stored, so a dismissal can't outlive its build: once `available` moves to a newer one, the key
// stops matching and the banner returns, which is what "not now" means.
const offer = computed<AppUpdate | undefined>(() => {
    const current = available.value;
    return current !== undefined && offerKey(current) !== dismissed.value ? current : undefined;
});

// `shown` is whether the window is on screen (workbench/window/onScreen.ts, which this layer cannot import): a Windows
// webview back from the tray never says it went hidden, so the document's own word would miss the return. Without it,
// the document's visibility. The first call starts the watch, so its source is the one that counts.
export const useAppUpdate = (shown?: Readonly<Ref<boolean>>): AppUpdateOffer => {
    watchForUpdates(shown);
    holdClock();
    return {
        offer,
        take: (): void => {
            const current = offer.value;
            if (current === undefined) {
                return;
            }
            if (current.kind === `app`) {
                // The app installs what it already holds and comes back on it; this page reloads with it.
                noteReload(`update`);
                openDesktopLink(DESKTOP_UPDATE_LINK);
                return;
            }
            noteReload(`update`);
            globalThis.location.reload();
        },
        dismiss: (): void => {
            if (available.value !== undefined) {
                dismissed.value = offerKey(available.value);
            }
        },
    };
};
