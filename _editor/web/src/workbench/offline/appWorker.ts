// THE APP'S SERVICE WORKER, registered on every load of the hosted editor (2026-10-26). One worker at `/sw.js`, scope `/`,
// does two jobs: web push (workbench/push/webPush.ts), and the editor's own copy of itself, which answers a navigation
// when app.intentic.dev cannot (public/sw.js). It used to be registered only when push was
// switched on, so the copy never existed for the readers who need it most: the ones who never asked for notifications.

import { platformHealth } from "../../lib/platform/platformHealth";
import { whenIdle } from "../../lib/whenIdle";

const APP_WORKER_URL = `/sw.js`;
const WARM_OFFLINE_MESSAGE = { type: `intentic-warm-offline` } as const;

/** Where this page was loaded, and what kind of build and window it is. */
export interface WorkerPlace {
    readonly protocol: string;
    readonly hostname: string;
    /** `window.isSecureContext`: a worker registers only in one (https, or a loopback address). */
    readonly secure: boolean;
    /** A production build: the dev server's modules are no shell to keep. */
    readonly production: boolean;
    /**
     * The desktop app's own window on a folder or this computer's sandboxes (`window.__INTENTIC_LOCAL__`), or a sandbox's
     * own copy of the editor at its `/editor/` (`window.__INTENTIC_SANDBOX_FACE__`), which its daemon serves and which has
     * no `/sw.js` to keep: the daemon being down is the one outage it cannot outlast anyway.
     */
    readonly localWindow: boolean;
    /**
     * Where the build is served from (`import.meta.env.BASE_URL`). The worker is the root's; the public demo, under
     * `/demo/` on the site, has none, and every visit to it logged the failed registration (2026-12-24).
     */
    readonly base: string;
}

/**
 * Whether this load keeps the editor's offline copy: a production build served from its origin's root over the web, never the desktop app's
 * own bundle (`tauri://localhost`, `http(s)://tauri.localhost`), which is the copy already and has no network to fall
 * back from. Pure.
 */
export const keepsOfflineCopy = (place: WorkerPlace): boolean =>
    place.production &&
    place.secure &&
    !place.localWindow &&
    place.base === `/` &&
    (place.protocol === `https:` || place.protocol === `http:`) &&
    place.hostname !== `tauri.localhost`;

/**
 * Whether the signed-in shell should ask the service worker to warm this build's remaining view and hub section chunks
 * into CacheStorage at idle. Skipped when the browser explicitly asks to save data. Pure.
 */
export const shouldWarmOfflineCopy = (place: WorkerPlace, saveData: boolean): boolean => keepsOfflineCopy(place) && !saveData;

/**
 * The registration, once its worker is active: what push subscribes through, and what the copy is kept by. Registered
 * with `updateViaCache: none` everywhere, push included, since a second register() naming another mode would start an
 * update of its own.
 */
export const appWorker = async (): Promise<ServiceWorkerRegistration> => {
    await navigator.serviceWorker.register(APP_WORKER_URL, { updateViaCache: `none` });
    return navigator.serviceWorker.ready;
};

/**
 * The registration this browser already holds, without registering one: what a read of push's state asks, since no
 * registration means no subscription either. Registering to answer a read put the worker in where nothing had asked for
 * it, a dev server or the demo under `/demo/`, which serves no `/sw.js`, and the browser logged the failed fetch.
 */
export const heldAppWorker = (): Promise<ServiceWorkerRegistration | undefined> => navigator.serviceWorker.getRegistration(`/`);

const placeOfThisPage = (): WorkerPlace => ({
    protocol: location.protocol,
    hostname: location.hostname,
    secure: window.isSecureContext,
    production: import.meta.env.PROD === true,
    localWindow: window.__INTENTIC_LOCAL__ !== undefined || window.__INTENTIC_SANDBOX_FACE__ === true,
    base: import.meta.env.BASE_URL,
});

const prefersReducedData = (): boolean => {
    const connection = (navigator as Navigator & { readonly connection?: { readonly saveData?: boolean } }).connection;
    return connection?.saveData === true;
};

/** Registers the worker once the page has loaded, so its install never competes with the first start for the network. */
export const installOfflineCopy = (): void => {
    if (!(`serviceWorker` in navigator) || !keepsOfflineCopy(placeOfThisPage())) {
        return;
    }
    const register = async (): Promise<void> => {
        try {
            await appWorker();
        } catch (error) {
            // Said and left: the editor runs as it did before there was a copy, and the next load tries again.
            console.warn(`[offline] the app's service worker could not be registered:`, error);
        }
    };
    if (document.readyState === `complete`) {
        void register();
    } else {
        window.addEventListener(`load`, () => void register(), { once: true });
    }
};

// allow(module-state): armed once when the signed-in shell mounts, surviving shell breakpoint remounts
let warmArmed = false;

const askWorkerToWarm = (): void => {
    whenIdle(() => {
        if (platformHealth.down.value || globalThis.navigator?.onLine === false || prefersReducedData()) {
            return;
        }
        void navigator.serviceWorker.ready
            .then((registration) => {
                // oxlint-disable-next-line unicorn/require-post-message-target-origin -- ServiceWorker.postMessage takes no targetOrigin.
                registration.active?.postMessage(WARM_OFFLINE_MESSAGE);
            })
            .catch(() => {
                // allow(silent-catch): background offline cache warming; the app keeps working if no worker is active.
            });
    }, 5_000);
};

/**
 * Arms background offline warming once the signed-in shell is mounted: asks the active service worker at idle to cache
 * the rest of this build's view and hub section chunks without evaluating them on the main thread, and repeats if a
 * newer service worker takes over in a long-lived desktop window or after an outage ends.
 */
export const warmOfflineCopy = (): void => {
    if (warmArmed || !(`serviceWorker` in navigator) || !shouldWarmOfflineCopy(placeOfThisPage(), prefersReducedData())) {
        return;
    }
    warmArmed = true;
    askWorkerToWarm();
    navigator.serviceWorker.addEventListener(`controllerchange`, askWorkerToWarm);
    platformHealth.onRecovered(askWorkerToWarm);
};
