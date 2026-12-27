// THE WAKING WINDOW: the stretch after this browser asked the platform to wake the active sandbox (useSandbox.ts
// `wake`), during which the connection loop redials fast because the sandbox is expected back any second
// (useSandboxLiveness.ts, connection.ts `nextAttemptDelayMs`). It opens on a wake the platform accepted, whether or not
// anything slept: a page asks whenever its stream breaks, and a container that restarted is back within seconds too. Only
// one that did sleep (`slept`) is a wake to a reader (`sleeperWakingFor`). It closes when the
// stream proves itself with a frame, when the active sandbox changes away, when the loop is torn down, or once
// WAKE_FAST_RETRY_MS has passed. Its own module rather than state in useSandbox.ts so the loop can read it without a
// suite that replaces useSandbox having to know it exists (2026-10-19).

// As long as the diagnosis waits for a sandbox asleep on its own machine before handing the reader what they can do
// (diagnosis/diagnose.ts ASLEEP_WAKE_PATIENCE_MS, which this layer cannot import: client sits below features). Past it
// the computer is likely off, and the loop goes back to its ladder rather than dial a box that is not coming once a
// second for as long as the tab is open. wakeWindow.test.ts holds the two equal (2026-10-19).
export const WAKE_FAST_RETRY_MS = 3 * 60_000;

interface WakeWindow {
    readonly at: number;
    readonly slept: boolean;
}

// When the platform first took a wake for the active sandbox in this wait, per sandbox id. A later ask in the same
// wait (useSandbox.ts asks again every minute it stays unreachable) leaves it where it is, so the window is bounded by the
// first ask and not renewed for as long as the sandbox stays away; only a frame, a switch away or a stop clears it. The one
// later ask that counts is the first to find it asleep, which is where its wake begins; the asks after that one find it
// starting and no longer asleep, and it stays the wake it is.
const windows = new Map<string, WakeWindow>();

export const openWakeWindow = (sandboxId: string, at: number, slept: boolean): void => {
    const held = windows.get(sandboxId);
    if (held === undefined || (slept && !held.slept)) {
        windows.set(sandboxId, { at, slept });
    }
};

export const closeWakeWindow = (sandboxId: string): void => {
    windows.delete(sandboxId);
};

// Every window at once: the loop the windows speed up has stopped, and whatever it was waiting for is no longer watched.
export const closeAllWakeWindows = (): void => {
    windows.clear();
};

const openFor = (sandboxId: string | undefined, now: number): WakeWindow | undefined => {
    const held = sandboxId === undefined ? undefined : windows.get(sandboxId);
    return held !== undefined && now - held.at < WAKE_FAST_RETRY_MS ? held : undefined;
};

// Whether `sandboxId` is expected back at `now`: a wake was taken for it in this wait, and not so long ago that it stopped
// being expected.
export const wakePendingFor = (sandboxId: string | undefined, now: number): boolean => openFor(sandboxId, now) !== undefined;

// Whether it is waking at `now`: that wake found it asleep.
export const sleeperWakingFor = (sandboxId: string | undefined, now: number): boolean => openFor(sandboxId, now)?.slept === true;
