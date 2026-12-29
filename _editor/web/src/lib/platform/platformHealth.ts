import { computed, readonly, ref } from "vue";
import { environment } from "../../app/environments/environment";

// WHETHER THE PLATFORM IS ANSWERING, as one reading every part of the editor shares (2026-11-09). Before this each caller
// found out on its own: the session check sent the reader to a full-screen outage page, a rename failed with an error,
// the switcher went quiet. Now every answer the platform gives (useApi.ts, the Better Auth client in useAuth.ts) and every
// call it could not answer is reported here, and the reading drives the small offline indicator in the status bar, the
// actions that wait for the platform, and the quiet return to normal when it answers again.
//
// THE RULE IS THE SAME ONE THE SERVICE WORKER AND THE EDGE COPY USE (public/sw.js `fallsBack`): no answer at all, 500,
// or 502–599 (Cloudflare's 52x and 530 for a box that is down) is down. Anything else is the platform answering, a
// refusal included: a 401 is the platform saying who you are not, which is the platform up.
//
// While it reads down, a cheap question (`GET /api/identity`, no session) is asked every PROBE_EVERY_MS and whenever the
// browser comes back online, so the reading turns up again by itself even in a window that asks the platform nothing.

type PlatformHealthState = `unknown` | `up` | `down`;

// Often enough that the indicator goes away within moments of the platform coming back, rarely enough that a window
// left open through a long outage asks a few hundred times an hour at most.
const PROBE_EVERY_MS = 15_000;
// A probe the platform never answers is cut here and counted as down.
const PROBE_TIMEOUT_MS = 8_000;
// How long an outage runs before it is worth a card over the work (`lasting`). A release replaces the api's container,
// which leaves it unanswering for 5 to 30 seconds, dozens of times on a busy day; a card for each of those was noise.
const LASTING_AFTER_MS = 45_000;

/** The statuses a dead platform is served as: 500, and 502 through 599. 501 and everything below are answers. */
export const isOutageStatus = (status: number): boolean => status === 500 || (status >= 502 && status <= 599);

const state = ref<PlatformHealthState>(`unknown`);
const down = computed(() => state.value === `down`);
// When the current outage began (ms); undefined while up.
const downSince = ref<number | undefined>(undefined);
// A call still failed LASTING_AFTER_MS into the outage: said by a failure, never by the time alone.
const lasting = ref(false);
const recovered = new Set<() => void>();
let nextProbe: ReturnType<typeof setTimeout> | undefined;

const markUp = (): void => {
    const wasDown = down.value;
    state.value = `up`;
    downSince.value = undefined;
    lasting.value = false;
    clearTimeout(nextProbe);
    nextProbe = undefined;
    if (wasDown) {
        for (const listener of recovered) {
            listener();
        }
    }
};

// One probe pending at a time, only while down: an up platform is heard about from the calls the editor makes anyway.
const markDown = (): void => {
    state.value = `down`;
    downSince.value ??= Date.now();
    lasting.value ||= Date.now() - downSince.value >= LASTING_AFTER_MS;
    // allow(product-polling): retry while the platform is down (and at once on the browser's `online`): an up platform is heard from the editor's own calls
    nextProbe ??= setTimeout(() => {
        nextProbe = undefined;
        void checkNow();
    }, PROBE_EVERY_MS);
};

const noteStatus = (status: number): void => (isOutageStatus(status) ? markDown() : markUp());

const checkNow = async (): Promise<PlatformHealthState> => {
    try {
        const answer = await fetch(`${environment.api.url}/api/identity`, { cache: `no-store`, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
        noteStatus(answer.status);
    } catch {
        // an unanswered probe is the reading it produces, down.
        markDown();
    }
    return state.value;
};

export const platformHealth = {
    state: readonly(state),
    down,
    downSince: readonly(downSince),
    /** Down for long enough to interrupt someone over, unlike a release's few seconds. */
    lasting: readonly(lasting),
    /** An answer the platform gave: its HTTP status. */
    noteStatus,
    /** A call the platform could not answer at all: a network error, a timeout. */
    noteUnreachable: markDown,
    /** Asks the platform now, the way the loop does; resolves with the reading after it. */
    checkNow,
    /** Called once each time the reading turns from down to up. */
    onRecovered: (listener: () => void): (() => void) => {
        recovered.add(listener);
        return () => recovered.delete(listener);
    },
};

// Back online is the moment a down platform is most likely answering again: ask at once rather than at the next tick.
globalThis.addEventListener?.(`online`, () => {
    if (platformHealth.down.value) {
        void platformHealth.checkNow();
    }
});

/**
 * Wraps one platform call so its outcome is reported: the answer's status, or that nothing answered. An abort the caller
 * asked for is not the platform's doing and is passed on unreported.
 */
export const reportedFetch = async (send: () => Promise<Response>): Promise<Response> => {
    let response: Response;
    try {
        response = await send();
    } catch (error) {
        if (!(error instanceof DOMException && error.name === `AbortError`)) {
            platformHealth.noteUnreachable();
        }
        throw error;
    }
    platformHealth.noteStatus(response.status);
    return response;
};
