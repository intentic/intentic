import { readonly, ref, type Ref, watch } from "vue";
import { awayFromWindow, windowTouchedAt } from "./inputAway";

// Whether anybody is using the app, on the evidence of input: false once every window of it has gone untouched for half an
// hour. An editor left on screen overnight kept every read it makes for a reader, a hundred or more daemon requests a
// minute on a busy sandbox (2026-12-23); unattended, it looks once a minute instead (unattendedReads.ts).
//
// Longer than inputAway.ts's ten minutes, which it builds on: a reader following a run without touching anything is
// common at ten and rare at thirty. And the whole app's, not one window's: a board on the second screen is being read
// while the reader types in a chat popped out beside it. So a window about to go quiet asks the others, and one that is
// used again tells them. A note carries WHEN somebody was last here, never merely that somebody is: two windows nobody
// touches would otherwise vouch for each other for good.

export const UNATTENDED_AFTER_MS = 30 * 60_000;

type AttendanceNote = { readonly kind: `ask` } | { readonly kind: `used`; readonly at: number };

// allow(module-state): one answer per window, which the app's windows agree on over the channel
const inUse = ref(true);
// The last use this window knows of beyond its own input: another window's, or this one being brought back.
let knownAt = Date.now();
let timer: ReturnType<typeof setTimeout> | undefined;

/** True until nobody has touched any window of the app for UNATTENDED_AFTER_MS. */
export const attended: Readonly<Ref<boolean>> = readonly(inUse);

const channel = typeof window === `undefined` || window.BroadcastChannel === undefined ? undefined : new BroadcastChannel(`intentic.attended`);

const post = (note: AttendanceNote): void => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel has no targetOrigin.
    channel?.postMessage(note);
};

const usedAt = (): number => Math.max(knownAt, windowTouchedAt());

// Answers from the last use known, and looks again when that could first be half an hour old. No clock while this window
// is being touched: inputAway.ts says when it stops.
const settle = (): void => {
    clearTimeout(timer);
    const left = UNATTENDED_AFTER_MS - (Date.now() - usedAt());
    inUse.value = left > 0;
    timer = left > 0 && awayFromWindow.value ? setTimeout(goQuiet, left) : undefined;
};

const goQuiet = (): void => {
    settle();
    if (!inUse.value) {
        post({ kind: `ask` });
    }
};

/** Somebody is at the app without having touched this window: it was brought back into sight, or given the focus. */
export const attend = (): void => {
    const returned = !inUse.value;
    knownAt = Date.now();
    settle();
    if (returned) {
        post({ kind: `used`, at: knownAt });
    }
};

/** The one entry point for a note from another window; exported for tests. */
export const receiveAttendanceNote = (note: AttendanceNote): void => {
    if (note.kind === `used`) {
        knownAt = Math.max(knownAt, note.at);
        settle();
    } else if (inUse.value) {
        post({ kind: `used`, at: usedAt() });
    }
};

watch(awayFromWindow, (away) => (away ? settle() : attend()), { flush: `sync` });

if (typeof window !== `undefined`) {
    window.addEventListener(`focus`, attend);
    channel?.addEventListener(`message`, (event: MessageEvent<AttendanceNote>) => receiveAttendanceNote(event.data));
    // A window just opened is somebody using the app, which the ones already quiet have not heard.
    post({ kind: `used`, at: knownAt });
}
