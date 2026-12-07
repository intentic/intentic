import { sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { WatchEvent, WatchingSession } from "@intentic/sandbox-contract/schemas/camera";
import { WATCH_EVENTS_MAX, type WatchEventsQuery, type WatchEventsRead } from "@intentic/sandbox-contract/schemas/camera-sessions";
import { type MaybeRefOrGetter, onScopeDispose, shallowRef, type ShallowRef, toValue, watch } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { useCameraApi } from "./cameraApi";
import { eventTime } from "./seeing";
import { onScreen } from "../../../workbench/window/onScreen";

// A WATCHING SESSION'S EVENTS AS THEY GROW (2026-12-02): each frame it kept and why, the gaps nothing could be seen in, and
// how it stopped, read from the start and then from the last one in hand. The daemon holds no read open for the next
// event, so while the session runs the page reads again when the watch's frame says the session moved on (a frame kept,
// a state changed), and on a slow clock besides; once it has stopped and nothing more is left, reading ends.

export interface WatchEventsView {
    readonly session: WatchingSession | undefined;
    readonly events: readonly WatchEvent[];
    // The last read failed, in the daemon's words; reading carries on after a pause.
    readonly error: string | undefined;
    // No session has this id (removed by retention, or never there): nothing will be read.
    readonly missing: boolean;
}

export interface WatchEventsSeams {
    readonly read: (input: WatchEventsQuery, signal: AbortSignal) => Promise<WatchEventsRead>;
    // Resolves when it is time to read again: the session moved on, or long enough passed.
    readonly next: (signal: AbortSignal) => Promise<void>;
    readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

// The pause before reading again after a read failed, and the longest a running session goes unread.
const RETRY_MS = 3_000;
const FALLBACK_MS = 15_000;

const EMPTY: WatchEventsView = { session: undefined, events: [], error: undefined, missing: false };

const queryOf = (id: string, since: string | undefined): WatchEventsQuery => (since === undefined ? { id, limit: WATCH_EVENTS_MAX } : { id, since, limit: WATCH_EVENTS_MAX });

/** The events of session `id` as each read leaves them, until the session has stopped and been read to its end. */
export async function* watchEventsViews(seams: WatchEventsSeams, id: string, signal: AbortSignal): AsyncGenerator<WatchEventsView> {
    let view = EMPTY;
    let since: string | undefined;
    // allow(product-polling): reads a session's events on the watch's frame; the fallback (15 s, paused out of sight) covers a frame missed while the session runs on the owner's computer
    while (!signal.aborted) {
        let answer: WatchEventsRead;
        try {
            answer = await seams.read(queryOf(id, since), signal);
        } catch (error) {
            if (signal.aborted) {
                return;
            }
            if (error instanceof SandboxHttpError && error.status === 404) {
                yield { session: view.session, events: view.events, error: undefined, missing: true };
                return;
            }
            view = { session: view.session, events: view.events, error: errorMessage(error), missing: false };
            yield view;
            await seams.wait(RETRY_MS, signal);
            continue;
        }
        if (signal.aborted) {
            return;
        }
        view = { session: answer.session, events: view.events.concat(answer.events), error: undefined, missing: false };
        const last = answer.events.at(-1);
        since = last === undefined ? since : eventTime(last);
        yield view;
        if (answer.more) {
            continue;
        }
        if (answer.session.state === `stopped`) {
            return;
        }
        await seams.next(signal);
    }
}

/**
 * Session `id`'s events, read while the calling component lives and started afresh when `id` changes; `moved` is what the
 * watch says of the session now, as a key (its frame count and state), whose change is the cue to read again.
 */
export const useWatchEvents = (id: MaybeRefOrGetter<string | undefined>, moved: () => string): ShallowRef<WatchEventsView> => {
    const api = useCameraApi();
    // The cue's waiters: a change of `moved` lets each go.
    let cued: (() => void)[] = [];
    watch(moved, () => {
        const waiting = cued;
        cued = [];
        for (const go of waiting) {
            go();
        }
    });
    const seams: WatchEventsSeams = {
        read: (input, signal) => api.events(input, signal),
        next: (signal) =>
            new Promise<void>((resolve) => {
                // The fallback runs only while the window is seen; the watch's cue lets it go whenever it comes.
                let timer: ReturnType<typeof setTimeout> | undefined;
                let stopFollowing = (): void => undefined;
                const go = (): void => {
                    clearTimeout(timer);
                    stopFollowing();
                    resolve();
                };
                stopFollowing = watch(
                    onScreen,
                    (seen) => {
                        clearTimeout(timer);
                        timer = seen ? setTimeout(go, FALLBACK_MS) : undefined;
                    },
                    { immediate: true },
                );
                cued.push(go);
                signal.addEventListener(`abort`, go, { once: true });
            }),
        wait: (ms, signal) => sleep(ms, { signal }),
    };
    const view = shallowRef<WatchEventsView>(EMPTY);
    let run: AbortController | undefined;
    const stop = (): void => {
        run?.abort();
        run = undefined;
    };
    watch(
        () => toValue(id),
        (session) => {
            stop();
            view.value = EMPTY;
            if (session === undefined) {
                return;
            }
            const mine = new AbortController();
            run = mine;
            void (async () => {
                for await (const next of watchEventsViews(seams, session, mine.signal)) {
                    if (mine.signal.aborted) {
                        return;
                    }
                    view.value = next;
                }
            })();
        },
        { immediate: true },
    );
    onScopeDispose(stop);
    return view;
};
