import { sleep } from "@intentic/base/async";
import { effectScope, type EffectScope, onScopeDispose, shallowRef, type ShallowRef, watch } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { type SandboxScope, useSandboxScope } from "../../../client/sandbox/scope/useSandboxScope";
import { useTier } from "../../../client/sandbox/useTier";
import { acquireStreamSlot } from "../../../lib/streamBudget";

// A SANDBOX'S WATCH STREAM, KEPT LIVE (2026-12-01, made general 2026-12-02): one stream of whole frames to a sandbox
// (`audio.watch`, `camera.watch`) for as long as anything on screen reads it, holding its last frame. The daemon sends
// everything at once and again on every change, so the frame in hand is always whole and nothing here polls. A dropped
// stream is opened again, backing off while it keeps failing; a daemon without the route (one from before it) answers
// 404, and the stream is not asked for again until the sandbox changes.

export interface WatchSeams<Frame> {
    readonly open: (signal: AbortSignal) => Promise<AsyncIterable<Frame>>;
    // One of the window's long-lived stream permits (streamBudget.ts), released after each attempt; undefined when the
    // signal ended the wait for one, or none came in time.
    readonly permit: (signal: AbortSignal) => Promise<(() => void) | undefined>;
    readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

// The pause before opening the stream again after it ended or failed, doubling per failure in a row up to the ceiling.
const RETRY_FLOOR_MS = 1_000;
const RETRY_CEILING_MS = 30_000;

export const retryDelay = (failures: number): number => Math.min(RETRY_CEILING_MS, RETRY_FLOOR_MS * 2 ** Math.max(0, failures - 1));

/**
 * Follows the watch until `signal` ends: every frame to `onFrame`, the stream opened again whenever it ends or fails.
 * Resolves once the signal ends it, or at once on a daemon that has no such route, after saying so with `undefined`.
 */
export const followWatch = async <Frame>(seams: WatchSeams<Frame>, signal: AbortSignal, onFrame: (frame: Frame | undefined) => void): Promise<void> => {
    let failures = 0;
    while (!signal.aborted) {
        const release = await seams.permit(signal);
        if (release !== undefined) {
            try {
                const frames = await seams.open(signal);
                for await (const frame of frames) {
                    failures = 0;
                    onFrame(frame);
                }
            } catch (error) {
                if (signal.aborted) {
                    return;
                }
                // The route is not there: a daemon from before it.
                // compat(daemon<1.437.0): no `audio.watch` or `camera.watch`, the routes this follows, both new in 1.437.0.
                if (error instanceof SandboxHttpError && error.status === 404) {
                    onFrame(undefined);
                    return;
                }
                failures += 1;
            } finally {
                release();
            }
        }
        if (signal.aborted) {
            return;
        }
        await seams.wait(retryDelay(Math.max(1, failures)), signal);
    }
};

export interface WatchStore<Frame> {
    // The last frame of the sandbox it follows; undefined before the first, after a switch, and on a daemon without the route.
    readonly frame: ShallowRef<Frame | undefined>;
    // Follows the sandbox `key` names, forgetting the last one's frame; undefined stops following.
    readonly follow: (key: string | undefined) => void;
}

/** A store over its seams: `follow(key)` with a sandbox's key starts following it, with undefined stops. */
export const createWatchStore = <Frame>(seams: WatchSeams<Frame>): WatchStore<Frame> => {
    const frame = shallowRef<Frame | undefined>();
    let following: { readonly key: string; readonly run: AbortController } | undefined;
    const follow = (key: string | undefined): void => {
        if (following?.key === key) {
            return;
        }
        following?.run.abort();
        following = undefined;
        frame.value = undefined;
        if (key === undefined) {
            return;
        }
        const run = new AbortController();
        following = { key, run };
        void followWatch(seams, run.signal, (next) => {
            if (!run.signal.aborted) {
                frame.value = next;
            }
        });
    };
    return { frame, follow };
};

/**
 * The live frame of route `route`'s stream, per sandbox scope: `use()` returns the frame of the sandbox the calling
 * component stands in, held for as long as the component lives. One store per scope and the readers holding it open: its
 * stream runs while at least one is mounted, so the rail's tile and a device page of the same sandbox share one stream.
 * Followed only where it can answer: the sandbox reachable, a daemon that serves the route, and a reader the route admits
 * (a guest is below its floor). The key is the sandbox, so a switch is a new stream with nothing carried over.
 */
export const watchPerScope = <Frame>(route: string, open: (scope: SandboxScope, signal: AbortSignal) => Promise<AsyncIterable<Frame>>) => {
    interface Followed {
        readonly store: WatchStore<Frame>;
        readonly effects: EffectScope;
        readers: number;
    }
    const followed = new Map<SandboxScope, Followed>();
    const startFollowing = (scope: SandboxScope): Followed => {
        const store = createWatchStore<Frame>({
            open: (signal) => open(scope, signal),
            permit: (signal) => acquireStreamSlot(`attach`, signal),
            wait: (ms, signal) => sleep(ms, { signal }),
        });
        const effects = effectScope(true);
        effects.run(() => {
            const { isGuest } = useTier();
            watch(
                () => (scope.reachable.value && !isGuest.value && scope.supportsRoute(route) ? scope.id.value : undefined),
                (key) => store.follow(key),
                { immediate: true },
            );
        });
        return { store, effects, readers: 0 };
    };
    return (): ShallowRef<Frame | undefined> => {
        const scope = useSandboxScope();
        const held = followed.get(scope) ?? startFollowing(scope);
        followed.set(scope, held);
        held.readers += 1;
        onScopeDispose(() => {
            held.readers -= 1;
            if (held.readers === 0 && followed.get(scope) === held) {
                followed.delete(scope);
                held.effects.stop();
                held.store.follow(undefined);
            }
        });
        return held.store.frame;
    };
};
