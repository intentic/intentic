import { setTimeout as sleep } from "node:timers/promises";
import { type FrameLog, type Picture, pictureOf, takePicture, toFit } from "./frames.js";
import type { ChangeWatch, Desktop, Patience, Rect } from "./types.js";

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
    // The caps for a screen that shows nothing new, and for one that goes on moving; `maxMs` where they are not said.
    readonly noneMs?: number;
    readonly movingMs?: number;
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
    const asked = deps.now();
    const last = asked + timing.maxMs;
    let deadline = Math.min(last, asked + (timing.noneMs ?? timing.maxMs));
    let changed: string | undefined;
    let seenAt = 0;
    let readMs = 0;
    // allow(product-polling): no screen raises an event for done drawing; cheap digests for at most `maxMs` after an action, once per action
    while (deps.now() + readMs < deadline) {
        const started = deps.now();
        const digest = await read();
        const at = deps.now();
        readMs = at - started;
        if (digest !== baseline || baseline === undefined) {
            if (digest !== changed) {
                // from its first change on it is the end of the changing that is waited for
                deadline = changed === undefined ? Math.min(last, at + (timing.movingMs ?? timing.maxMs)) : deadline;
                changed = digest;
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
    return changed === undefined ? "unchanged" : "moving";
};

// The desktop's timing: how long a screen that shows nothing new is waited on (a press a program answers is drawn within a
// frame or two, and one that answers later is what `wait until change` is for), and one that never holds still, as with a
// video playing on it. Both were 1.5 s on X11 and Windows until 2027-01-02, which every press beside a video cost in full.
const PATIENCE: Patience = { noneMs: 700, quietMs: 80, movingMs: 300 };
export const DESKTOP_SETTLE: SettleTiming = { ...PATIENCE, maxMs: 1_500, pollMs: 50 };

// Waits on a watch armed before the action for what the action changed in `region`, and answers the picture that ended the
// wait; undefined where the watch could not say. Nothing is captured until the screen's own word that something was drawn.
export const pictureOnceSettled = async (screen: Desktop, log: FrameLog, region: Rect | undefined, watch: ChangeWatch): Promise<Picture | undefined> => {
    const before = log.latest()?.digest;
    const deadline = Date.now() + DESKTOP_SETTLE.maxMs;
    let left = DESKTOP_SETTLE.maxMs;
    // allow(product-polling): each turn waits for the screen's word that something was drawn; none is taken without it
    for (;;) {
        const outcome = await watch.wait({ ...PATIENCE, noneMs: Math.min(PATIENCE.noneMs, left) }, toFit).catch(() => undefined);
        if (outcome === undefined) {
            return undefined;
        }
        const picture = await pictureFrom(screen, region, watch);
        left = deadline - Date.now();
        // What was drawn first may have left every pixel as it was (a pointer's shape, a button lit and dark again) while the
        // program has yet to answer.
        if (outcome !== "settled" || picture.digest !== before || left <= 0) {
            return picture;
        }
    }
};

const pictureFrom = async (screen: Desktop, region: Rect | undefined, watch: ChangeWatch): Promise<Picture> => {
    const seen = watch.shown?.();
    return seen === undefined ? await takePicture(screen, region) : pictureOf(seen.area, seen.shown);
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

/* WAITING FOR THE SCREEN ITSELF (2027-01-02). An agent that waited for an install, a page or an answer looked again and
   again: a call, a turn of the model and a whole picture each time. `change` ends once the watched part no longer shows what
   it did, and has held still or gone on for a moment; `still` once nothing was drawn there for a while. */
export type Until = "change" | "still";

// How long nothing may be drawn for a screen to count as done: a spinner or a progress bar moves several times in it.
const STILL_MS = 700;
// The longest one wait for the screen's word is, after which it is looked at: what came between two arms is seen then.
const SLICE_MS = 2_000;
const POLL_MS = 200;

// A watch for a screen that says nothing itself: it is looked at instead, a few times a second.
const lookingWatch = async (screen: Desktop, region: Rect | undefined): Promise<ChangeWatch> => {
    let seen = await takePicture(screen, region);
    return {
        wait: async (patience) =>
            await waitForScreenToSettle(
                async () => {
                    seen = await takePicture(screen, region);
                    return seen.digest;
                },
                seen.digest,
                { ...patience, maxMs: patience.noneMs + patience.movingMs, pollMs: POLL_MS },
            ),
        close: () => undefined,
    };
};

// Whether it came within `maxMs`. `before` is the digest the part had when the agent last saw it, where it did: what
// changed between its look and this call is the change it asks for.
export const waitUntil = async (
    screen: Desktop,
    region: Rect | undefined,
    { until, maxMs, before }: { readonly until: Until; readonly maxMs: number; readonly before: string | undefined },
): Promise<boolean> => {
    const deadline = Date.now() + maxMs;
    let was = before;
    const changed = async (): Promise<boolean> => {
        const { digest } = await takePicture(screen, region);
        was ??= digest;
        return digest !== was;
    };
    // allow(product-polling): each turn waits for the screen's word that something was drawn, where it gives one
    for (;;) {
        // Listening before the look, so nothing falls between the two.
        const watch = ("watchChanges" in screen ? await screen.watchChanges?.(region).catch(() => undefined) : undefined) ?? (await lookingWatch(screen, region));
        try {
            if (until === "change" && (await changed())) {
                return true;
            }
            const slice = Math.min(SLICE_MS, Math.max(0, deadline - Date.now()));
            const outcome = await watch.wait(
                until === "still" ? { noneMs: STILL_MS, quietMs: STILL_MS, movingMs: slice } : { ...PATIENCE, noneMs: slice, movingMs: Math.min(slice, PATIENCE.movingMs) },
            );
            if (until === "still" && (outcome === "settled" || outcome === "unchanged")) {
                return true;
            }
        } finally {
            watch.close();
        }
        if (Date.now() >= deadline) {
            return until === "change" && (await changed());
        }
    }
};
