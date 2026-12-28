import { type BackoffOptions, createBackoff } from "@intentic/base/async";
import { RunnerWakeRequestSchema } from "@intentic/sandbox-contract/protocol/doors/runner-wake";
import { join } from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";

/* THE WAKES A RUNNER COULD NOT HAND ITS PARENT (2026-12-28). A parent out of reach once meant the runner delivered the
   wake itself, which started a turn the parent never heard of (wake.ts has what that costs). They wait here instead, on
   the history volume, oldest first, until the parent answers: tried again on a clock that slows to a minute, and at once
   when the parent's link comes back. Each goes under the message id it was given when it was filed, which the parent
   reads as the same wake however often it arrives, so one whose answer was lost is not said twice. */

// Kept as long as the sandbox-to-sandbox outbox keeps a message (S2S_OUTBOX_KEEP_MS): a parent gone longer is gone.
const KEPT_MS = 7 * 24 * 60 * 60 * 1000;
// A watch firing against a dead parent fills a list, never the disk; the oldest goes first.
const MOST = 1000;
const RETRY: BackoffOptions = { floorMs: 5_000, capMs: 60_000 };

const FiledWakeSchema = z.object({ wake: RunnerWakeRequestSchema.required({ messageId: true }), at: z.number() });
type FiledWake = z.infer<typeof FiledWakeSchema>;
export type NamedWake = FiledWake["wake"];

const RunnerWakesSchema = z.object({ wakes: z.array(FiledWakeSchema) });
type RunnerWakes = z.infer<typeof RunnerWakesSchema>;

export const runnerWakesDocument = defineDocument({
    root: "history",
    path: "runner-wakes.json",
    // Wakes for this runner's own parent, about work that ran here: nothing to another sandbox.
    portability: "derived",
    schema: RunnerWakesSchema,
});

export interface WakeQueue {
    // Files a wake behind every other and has it tried again in its time.
    readonly file: (wake: NamedWake) => Promise<void>;
    // Whether a wake for this conversation waits, which a later one for it goes behind.
    readonly holds: (conversationId: string) => Promise<boolean>;
    // The parent may be back: tries everything waiting, now.
    readonly kick: () => void;
    readonly stop: () => void;
}

export interface WakeQueueDeps {
    readonly historyRoot: string;
    // Hands one to the parent: true once it is dealt with, false while the parent does not answer.
    readonly deliver: (wake: NamedWake) => Promise<boolean>;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now?: () => number;
    readonly retry?: BackoffOptions;
}

export const createWakeQueue = ({ historyRoot, deliver, logger, now = Date.now, retry = RETRY }: WakeQueueDeps): WakeQueue => {
    const file = openDocument<typeof runnerWakesDocument, RunnerWakes>(runnerWakesDocument, join(historyRoot, runnerWakesDocument.path), {
        fallback: () => ({ wakes: [] }),
    });
    const backoff = createBackoff(retry);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let draining: Promise<void> | undefined;
    // Kicked, or handed another wake, while a drain was out: that drain may have asked too early, so it goes round again.
    let again = false;
    let stopped = false;

    const kept = (wakes: readonly FiledWake[]): FiledWake[] => {
        const fresh = wakes.filter((entry) => now() - entry.at < KEPT_MS).slice(-MOST);
        if (fresh.length < wakes.length) {
            logger.warn({ dropped: wakes.length - fresh.length }, "runner: wakes its parent never took were let go");
        }
        return fresh;
    };

    // Another try in its time, each failure in a row waiting longer. The link coming back kicks at once (runner-link.ts);
    // this is for a parent whose link holds while its door times out or refuses, which nothing announces the end of.
    const later = (): void => {
        clearTimeout(timer);
        timer = setTimeout(kick, backoff.next());
        timer.unref();
    };

    // One pass, oldest first, ended by the first the parent does not answer: they all go to the same one.
    const pass = async (): Promise<boolean> => {
        for (;;) {
            const next = (await file.read()).wakes[0];
            if (next === undefined || stopped) {
                return true;
            }
            const { wake } = next;
            if (!(await deliver(wake))) {
                return false;
            }
            await file.update((stored) => ({ wakes: stored.wakes.filter((entry) => entry.wake.messageId !== wake.messageId) }));
        }
    };

    const drain = async (): Promise<void> => {
        clearTimeout(timer);
        await file.update((stored) => ({ wakes: kept(stored.wakes) }));
        again = false;
        const clear = await pass();
        if (stopped || again) {
            return;
        }
        if (clear) {
            backoff.reset();
        } else {
            later();
        }
    };

    const kick = (): void => {
        if (stopped) {
            return;
        }
        if (draining !== undefined) {
            again = true;
            return;
        }
        draining = drain()
            .catch((error: Error) => {
                logger.warn({ err: error }, "runner: its waiting wakes could not be read");
                later();
            })
            .finally(() => {
                draining = undefined;
                if (again) {
                    kick();
                }
            });
    };

    return {
        file: async (wake) => {
            await file.update((stored) => ({ wakes: kept([...stored.wakes, { wake, at: now() }]) }));
            logger.warn({ conversationId: wake.conversationId, messageId: wake.messageId }, "runner: the parent does not answer, so a wake waits here for it");
            // The attempt that failed was a moment ago, so the next one waits its turn; a pass going on may be past this
            // one's place already, so it goes round again.
            if (draining !== undefined) {
                again = true;
            } else if (!stopped) {
                later();
            }
        },
        holds: async (conversationId) => (await file.read()).wakes.some((entry) => entry.wake.conversationId === conversationId),
        kick,
        stop: () => {
            stopped = true;
            clearTimeout(timer);
        },
    };
};
