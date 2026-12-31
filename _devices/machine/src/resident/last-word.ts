import { within } from "@intentic/base/async";
import { runIc } from "../device/tools/ic-run.js";

/* THIS COMPUTER MAY BE GOING DOWN (2026-12-31). The platform tells an owner whose sandbox went silent, and a computer that
 * was switched off must not look like one that died. Its system ends this agent with the signal an update of it does, so
 * the agent says only that it ends (`ic sandbox going agent`), which the platform counts beside a silence and nowhere else.
 * An ic from before has no such command and says nothing. */

// What stops this agent waits a few seconds for it (supervision.ts), and it has more to do in them. The ic goes on by
// itself after that, in a process group of its own.
const WORD_MS = 1_500;

export const sayGoing = async (run: typeof runIc = runIc, waitMs: number = WORD_MS): Promise<void> => {
    await within(
        async () => {
            await run(["sandbox", "going", "agent"], () => undefined).catch(() => undefined);
        },
        waitMs,
        undefined,
    );
};
