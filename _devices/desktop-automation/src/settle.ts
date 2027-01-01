import { setTimeout as sleep } from "node:timers/promises";
import { type FrameLog, type Picture, takePicture } from "./frames.js";
import type { ChangeWatch, Desktop, Rect } from "./types.js";

// WAITING FOR A SCREEN TO SHOW WHAT AN ACTION DID BEFORE THE CONFIRMING SCREENSHOT (2026-10-20). A fixed beat was
// both too long (a click that redraws at once still waited it out) and too short (an app that reacts after it was
// answered "the screen did not change"). No screen raises an event for "done drawing", so the wait reads cheap digests of
// it and ends once one differs from the frame before the action and the next one is the same: changed, then still.

export interface SettleTiming {
    // The cap: past it the confirming screenshot is taken whatever the screen is doing (a video never holds still).
    readonly maxMs: number;
    // How long a changed screen must hold still to count as done.
    readonly quietMs: number;
    // The pause between reads; a slow read (adb) is its own pause on top.
    readonly pollMs: number;
}

export type SettleOutcome = "settled" | "unchanged" | "moving";

export interface SettleDeps {
    readonly now: () => number;
    readonly sleep: (ms: number) => Promise<void>;
}

const realDeps: SettleDeps = { now: Date.now, sleep: async (ms) => void (await sleep(ms)) };

// `settled`: changed and held still. `unchanged`: never moved off `baseline` within the cap (the action did nothing
// visible, or does it later). `moving`: still changing at the cap. A read is not started when the last one says it would
// end past the cap, so a slow screen costs the cap, not the cap plus a read.
export const waitForScreenToSettle = async (
    read: () => Promise<string>,
    baseline: string | undefined,
    timing: SettleTiming,
    deps: SettleDeps = realDeps,
): Promise<SettleOutcome> => {
    const deadline = deps.now() + timing.maxMs;
    let last: string | undefined;
    let seenAt = 0;
    let readMs = 0;
    // allow(product-polling): no screen raises an event for done drawing; cheap digests for at most `maxMs` after an action, once per action
    while (deps.now() + readMs < deadline) {
        const started = deps.now();
        const digest = await read();
        const at = deps.now();
        readMs = at - started;
        if (digest !== baseline || baseline === undefined) {
            if (digest !== last) {
                last = digest;
                seenAt = at;
            } else if (at - seenAt >= timing.quietMs) {
                return "settled";
            }
        }
        if (deps.now() + timing.pollMs + readMs >= deadline) {
            break;
        }
        await deps.sleep(timing.pollMs);
    }
    return last === undefined ? "unchanged" : "moving";
};

// The desktop's timing. The cap is the most an app is given to react (2026-10-20); the old fixed beat was 400 ms,
// which a menu opening on a busy machine outran.
export const DESKTOP_SETTLE: SettleTiming = { maxMs: 1_500, quietMs: 80, pollMs: 50 };

// What was drawn first may have left every pixel as it was (a pointer's shape, a button lit and dark again) while the
// program has yet to answer: how much longer it is given to.
const ANSWERS_LATE_MS = 700;

// Waits on a watch armed before the action for what the action changed in `region`, and answers the picture that ended the
// wait; undefined where the watch could not say. Nothing is captured until the screen's own word that something was drawn.
export const pictureOnceSettled = async (screen: Desktop, log: FrameLog, region: Rect | undefined, watch: ChangeWatch): Promise<Picture | undefined> => {
    const before = log.latest()?.digest;
    const deadline = Date.now() + DESKTOP_SETTLE.maxMs;
    let left = DESKTOP_SETTLE.maxMs;
    // allow(product-polling): each turn waits for the screen's word that something was drawn; none is taken without it
    for (;;) {
        const outcome = await watch.wait(left, DESKTOP_SETTLE.quietMs).catch(() => undefined);
        if (outcome === undefined) {
            return undefined;
        }
        const picture = await takePicture(screen, region);
        left = Math.min(deadline - Date.now(), ANSWERS_LATE_MS);
        if (outcome !== "settled" || picture.digest !== before || left <= 0) {
            return picture;
        }
    }
};

// Waits for `region` (the whole desktop when undefined) to settle after an action, by looking again and again: for a
// screen that says nothing itself of what is drawn on it (pictureOnceSettled). Answers the last picture read during
// the wait so the caller reuses it instead of capturing and shrinking the settled screen a second time.
export const settlePicture = async (
    screen: Desktop,
    log: FrameLog,
    region: Rect | undefined,
): Promise<{ readonly outcome: SettleOutcome; readonly picture: Picture | undefined }> => {
    let lastPicture: Picture | undefined;
    const outcome = await waitForScreenToSettle(
        async () => {
            lastPicture = await takePicture(screen, region);
            return lastPicture.digest;
        },
        log.latest()?.digest,
        DESKTOP_SETTLE,
    );
    return { outcome, picture: lastPicture };
};
