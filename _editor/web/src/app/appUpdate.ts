import { compareVersions } from "@intentic/sandbox-contract/state/versions";
import { usePoll } from "@intentic/ui/async";
import { noteReload } from "@intentic/ui/reload-reason";
import { deviceKey, storedValue, storeValue } from "@intentic/ui/storage";
import { computed, effectScope, type EffectScope, getCurrentScope, onScopeDispose, ref, type ComputedRef, type Ref } from "vue";
import { DESKTOP_UPDATE_EVENT, DESKTOP_UPDATE_LINK, desktopApp, openDesktopLink, type DesktopUpdateEvent } from "./environments/desktop";
import { localFace } from "./environments/local";
import { buildId } from "./buildEpoch";
import { updatePace } from "./preferences/updatePace";

// One offer merges two causes, a stale tab (the deploy moved) and a stale desktop app (a build finished
// downloading), so they can't become two contradicting banners. The app is almost never reloaded (the desktop
// window hides on close instead of closing), so staying current depends on this file. A dismissal lasts only until the
// next build ships.
//
// WHO IS ASKED (2026-12-29, preferences/updatePace.ts). Somebody who follows the releases is offered each one as it is out.
// Everybody else is asked nothing: a newer deploy waits here (`waitingQuietly`) until nobody is at the window, when
// shell/quietUpdate.ts takes it (`takeQuietly`), and is offered only once it has waited a week, or when this page's
// release is one to leave at once (urgent.json). The app holds its own download to the same choice (its update.rs) and
// says nothing of it here until it is to be offered.

/** How often to ask what is deployed. Long: the answer only matters when the user next has a natural pause. */
const POLL_EVERY_MS = 15 * 60 * 1000;

// A tab back from the background is the most likely to be stale, but not worth rechecking on every alt-tab.
const RECHECK_ON_FOCUS_AFTER_MS = 2 * 60 * 1000;

/** How long a newer deploy waits for nobody to be at the window before it is offered after all. */
export const OFFERED_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export type AppUpdate =
    // A downloaded, verified build in the desktop app; taking it restarts the app (which also reloads this page), so
    // it supersedes `web` rather than stacking with it.
    | { readonly kind: "app"; readonly version: string }
    /* A newer web build is deployed. Taking it is a reload of this tab. */
    | { readonly kind: "web" }
    /* A lazy chunk of the build this page is already running never arrived. Not an update, and the reload is a repair
       rather than a pick-up, but the same one click fixes it. */
    | { readonly kind: "incomplete" };

interface Deployed {
    readonly build: string;
    /** This page's release is one to leave at once, as that deploy says it. */
    readonly urgent: boolean;
}

// the desktop app's downloaded build, once the app offers it
const downloaded = ref<string | undefined>(undefined);
// another build of this app is deployed than this page runs
const moved = ref<Deployed | undefined>(undefined);
// that build has waited OFFERED_AFTER_MS for nobody to be here
const overdue = ref(false);
let movedAt = 0;
// a piece of the build this page runs never arrived
const incomplete = ref(false);

// The desktop update wins: taking it restarts the app, which reloads this page anyway. The repair comes last, since a
// deploy on offer already asks for the same click for a reason the user can act on; one that waits quietly does not.
const available = computed<AppUpdate | undefined>(() => {
    if (downloaded.value !== undefined) {
        return { kind: `app`, version: downloaded.value };
    }
    if (moved.value !== undefined && (updatePace.value === `asap` || moved.value.urgent || overdue.value)) {
        return { kind: `web` };
    }
    return incomplete.value ? { kind: `incomplete` } : undefined;
});

/** A newer deploy this person takes while away is out: shell/quietUpdate.ts waits for its moment. */
export const waitingQuietly = computed(() => updatePace.value === `away` && moved.value !== undefined);

// which newer build the reader waved away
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

// Whether this page's release is one the deploy says to leave at once: `leave` names the last such release (urgent.json,
// emitted into build.json). A page of no release (a checkout, a dev server) is told of none.
const leavesNow = (leave: unknown): boolean => {
    const running = import.meta.env.RELEASE;
    return typeof leave === `string` && typeof running === `string` && compareVersions(running, leave) <= 0;
};

// What's deployed, per `build.json` (emitted beside the bundle by vite.shared.ts's buildStamp, under the build's own
// base, so the demo at `/demo/` asks its own), fetched past every cache. Every failure reads as silently "no
// information" — offline, mid-deploy, or predating the stamp must never show a banner.
const deployedBuild = async (): Promise<Deployed | undefined> => {
    try {
        const response = await fetch(`${import.meta.env.BASE_URL}build.json`, { cache: `no-store`, credentials: `omit` });
        if (!response.ok) {
            return undefined;
        }
        const body = (await response.json()) as { buildId?: unknown; leave?: unknown };
        return typeof body.buildId === `string` && body.buildId !== `` ? { build: body.buildId, urgent: leavesNow(body.leave) } : undefined;
    } catch {
        return undefined;
    }
};

// Pure identity check, kept apart from the fetch: a dev build reports `dev` on both sides (never triggers), and
// "different" rather than "newer" catches a rollback too, a just-pulled version is exactly as stale as an old one.
export const isStaleBuild = (running: string, deployed: string | undefined): boolean =>
    deployed !== undefined && running !== `dev` && deployed !== `dev` && deployed !== running;

// Asks, and answers what is deployed where that is another build. No answer leaves what is known as it was; this page's own
// build back in place (a rollback of the newer one) leaves nothing to take.
const poll = async (): Promise<Deployed | undefined> => {
    lastPoll = Date.now();
    const deployed = await deployedBuild();
    if (deployed === undefined) {
        return undefined;
    }
    if (!isStaleBuild(buildId(), deployed.build)) {
        moved.value = undefined;
        overdue.value = false;
        return undefined;
    }
    if (moved.value === undefined) {
        movedAt = Date.now();
    }
    moved.value = deployed;
    overdue.value = Date.now() - movedAt >= OFFERED_AFTER_MS;
    return deployed;
};

// The build this tab last reloaded onto by itself. A page still on its old build after that is being served it by something
// a reload does not move (a proxy, a host half way through its deploy), and reloads for that one no more.
const TAKEN_KEY = deviceKey(`intentic.quietUpdate`);

/**
 * Reload onto a newer deploy with nobody pressing for it. Asks what is deployed first, which also proves the host is
 * there to load it from; `still` is asked after that, since somebody may have come back meanwhile. Answers whether the
 * page is on its way.
 */
export const takeQuietly = async (still: () => boolean): Promise<boolean> => {
    const deployed = await poll();
    if (deployed === undefined || storedValue(TAKEN_KEY, `session`) === deployed.build || !still()) {
        return false;
    }
    if (!noteReload(`quiet-update`)) {
        return false;
    }
    storeValue(TAKEN_KEY, deployed.build, `session`);
    globalThis.location.reload();
    return true;
};

/** Whether this page is on a build it went to by itself, or the app came back on one that way. */
export const updatedQuietly = (): boolean => storedValue(TAKEN_KEY, `session`) === buildId() || desktopApp()?.updatedQuietly === true;

/** Ask what is deployed, unless that was asked within `within` ms: for a window out of sight, whose own clock waits. */
export const askDeployed = async (within: number): Promise<void> => {
    if (watches && Date.now() - lastPoll > within) {
        await poll();
    }
};

/**
 * A lazily-imported piece of this page's own bundle that could not be fetched — a grammar, a viewer, a diagram. A
 * browser remembers a module whose fetch failed for the life of the document and will not ask for it again, so
 * whatever needed it stays blank however many times the user reopens the file: a reload is the only repair, and this
 * is the one place that offers one.
 */
export const reportIncompleteBundle = (): void => {
    incomplete.value = true;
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
        downloaded.value = alreadyDownloaded;
    }
    window.addEventListener(DESKTOP_UPDATE_EVENT, (event) => {
        const version = (event as CustomEvent<DesktopUpdateEvent>).detail?.version;
        if (typeof version === `string`) {
            // None: the app takes back its offer, the reader having chosen to be asked no more.
            downloaded.value = version === `` ? undefined : version;
        }
    });

    watches = true;
    shownSource = shown;
};

// An offer the next answer cannot change: the app's own download, or a deploy on offer (any later one is the same reload).
// An incomplete bundle is not one, since a deploy can still move under it; nor is a deploy that waits quietly, since it
// can come to be urgent, or a week old.
const offerSettled = (): boolean => available.value?.kind === `app` || available.value?.kind === `web`;

// The clock that asks what is deployed, held by the scopes that read the offer and stopped with the last of them (a
// caller outside any scope holds it for the document's life). It asks nothing while the offer is settled, and goes on
// should the reader's choice unsettle it. Out of sight it waits; the window coming back asks at once unless it asked
// within the last couple of minutes.
let holders = 0;
let clock: EffectScope | undefined;

const startClock = (): void => {
    if (clock !== undefined) {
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
                if (!offerSettled() && Date.now() - lastPoll > RECHECK_ON_FOCUS_AFTER_MS) {
                    await poll();
                }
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
