import { type Loaded, useLoaded } from "@intentic/extension-api";
import { isStaleChunkError, loadChunk } from "@intentic/ui";
import { type ComputedRef, computed, inject, onScopeDispose, ref, shallowRef, watch } from "vue";
import { routerKey } from "vue-router";
import { directMode } from "../../client/directory/directState";
import { platformHealth } from "../../lib/platform/platformHealth";

// A VIEW'S CODE, AS A READ. A route's view (asyncView.ts), a hub's section (workbench/hub/lazySection.ts) and an
// extension's view (core-views/ExtensionView.vue) are each a chunk fetched the first time it is drawn, and each waits for
// it the same way: one fetch shared by every mount and the idle prefetcher, kept for the life of the tab once landed so a
// revisit draws at once, fetched afresh after a failure rather than replaying it, and a dead chunk answered by
// loadChunk's one reload onto the page just landed on (unless Intentic / the network is down, in which case the view
// stays on an offline notice and retries automatically when Intentic answers again). What a mount has of it is a
// `Loaded` drawn by <Await>, plus whether the failure is an uncached view during an outage.

export interface ViewChunk<T> {
    /** Fetches the chunk once for every caller; a failed fetch is fetched afresh next time. */
    readonly fetch: () => Promise<void>;
    /** The landed code, or undefined until then. Reactive. */
    readonly landed: () => T | undefined;
}

export interface ChunkLoaded<T> {
    /** The chunk read as a `Loaded`, handed directly to `<Await>`. */
    readonly loaded: ComputedRef<Loaded<T>>;
    /** True when the chunk failed to fetch because the editor's host or network was unreachable. */
    readonly offline: ComputedRef<boolean>;
}

// What a wait ended in: nothing when it landed, the caught error when it did not.
const outcomeOf = async <T>(wait: Promise<T>): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: unknown }> => {
    try {
        await wait;
        return { ok: true };
    } catch (error) {
        return { ok: false, error };
    }
};

export const viewChunk = <T>(load: () => Promise<T>): ViewChunk<T> => {
    // Survives unmounts, so a view drawn once (or warmed) draws synchronously from then on.
    const resolved = shallowRef<T | undefined>(undefined);
    let inflight: Promise<void> | undefined;
    const fetch = (): Promise<void> => {
        if (inflight === undefined) {
            const fetching = load().then(
                (landed) => {
                    resolved.value = landed;
                },
                (error: unknown) => {
                    // A later mount or retry fetches again rather than replaying this rejection forever.
                    if (inflight === fetching) {
                        inflight = undefined;
                    }
                    throw error;
                },
            );
            inflight = fetching;
        }
        return inflight;
    };
    return { fetch, landed: () => resolved.value };
};

/**
 * A mount's wait for the chunk `chunk()` names now (it may change under a mounted host, as an extension's view does).
 * Only a mount answers a dead chunk with a reload, never the idle prefetcher; one in flight never settles, so the wait
 * stays up while the page goes. Nothing named yet is a wait while `pending()` (the host still finding the view out),
 * else nothing asked for. When a chunk fails to fetch while Intentic is unreachable, `offline` becomes true and the
 * mount automatically retries once Intentic or the network recovers.
 */
export const useChunkLoaded = <T>(chunk: () => ViewChunk<T> | undefined, pending: () => boolean = () => false): ChunkLoaded<T> => {
    // Outside a router (an extension's view in a side panel of a window without one) the reload lands where the reader is.
    const router = inject(routerKey, undefined);
    const failure = ref<string | undefined>(undefined);
    const chunkError = ref(false);
    const trying = ref(false);
    const attempt = (): void => {
        const asked = chunk();
        if (asked === undefined || asked.landed() !== undefined) {
            return;
        }
        failure.value = undefined;
        chunkError.value = false;
        trying.value = true;
        const target = router === undefined ? undefined : router.resolve(router.currentRoute.value.fullPath).href;
        void outcomeOf(loadChunk(asked.fetch, target)).then((outcome) => {
            if (chunk() === asked) {
                if (!outcome.ok) {
                    chunkError.value = isStaleChunkError(outcome.error);
                    failure.value = String(outcome.error);
                }
                trying.value = false;
            }
        });
    };
    watch(chunk, attempt, { immediate: true });
    // Once Intentic answers again (or the browser comes back online), retry an uncached view automatically so the
    // reader doesn't have to click Try again across every tab they visited during the outage.
    const retryOnRecover = (): void => {
        if (chunkError.value && failure.value !== undefined) {
            attempt();
        }
    };
    const stopRecovered = platformHealth.onRecovered(retryOnRecover);
    globalThis.addEventListener?.(`online`, retryOnRecover);
    onScopeDispose(() => {
        stopRecovered();
        globalThis.removeEventListener?.(`online`, retryOnRecover);
    });
    // The chunk is what the host's <Await> waits on as its own answer, not a read joined to the region around it.
    const loaded = useLoaded<T>(
        () => {
            const asked = chunk();
            return {
                data: asked?.landed(),
                error: failure.value,
                fetching: trying.value,
                wanted: asked !== undefined || pending(),
                retry: attempt,
            };
        },
        { join: false },
    );
    const offline = computed(() => chunkError.value && (platformHealth.down.value || directMode.value || globalThis.navigator?.onLine === false));
    return { loaded, offline };
};
