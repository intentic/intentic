import { serialLock } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { ExtensionServerApi } from "@intentic/extension-api";
import { jobOnLadder } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import { PIPELINE_FIX, PIPELINE_REPAIR } from "../ci-fix.js";
import type { PipelinesDaemon } from "../daemon.js";
import type { Logger } from "../log.js";
import type { RepairStore } from "../repair-store.js";

/* THE OWNER'S SWITCH FOR MAIN'S REPAIR (2026-12-21). Until then main's repair asked this extension's own `autoRepair`
   setting, whatever rung its job was on, while every other source of findings started its fix job unasked only while that
   job was on a rung of the model ladder (Sandbox ▸ Agent ▸ Jobs; the sandbox's extensions/problems/). Main's repair is
   now a job of its own, `pipeline-repair`, split from `pipeline-fix`, and that job being on a rung is its only switch:
   under "Not assigned" main's failure is only reported. The setting is gone.

   No event tells a backend that a job moved on the Jobs page, so the answer is read from the daemon when it is asked
   (GET /settings/model-roles), and kept for a few seconds, since main's fix agent asks it several times for one frame.

   What each sandbox had is carried onto the job once, before the switch answers anything. A sandbox whose owner placed
   its jobs holds a map of job to rung in which the new job is absent, which reads as "Not assigned": without the carry
   main's repair would stop there without a word, and one whose owner had switched `autoRepair` off would have repairs
   start again. So at the first activation the job goes off the ladder where the stored setting is off, and beside
   `pipeline-fix`, on the rung main's repair ran on, everywhere else (POST /settings/model-roles/own, which the daemon
   lets only the job's own extension ask). The mark that it was done is kept in the repair record, and the stored setting
   is never read after it. A carry that failed is tried again at the next activation; until then an off that was not
   carried holds the switch off, since a repair the owner switched off must never start, and any other sandbox gets the
   ladder's own answer. */

// The setting main's repair asked until 2026-12-21. The manifest no longer declares it; a value the owner stored under it
// is still returned by the settings read, which is what the carry reads once.
const AUTO_REPAIR = "autoRepair";

// How long an answer is kept.
const MEMO_MS = 5_000;
let memoMs = MEMO_MS;

// What became of the carry: made (now or at an earlier activation), not made with the stored setting off or unread,
// which holds the switch off, or not made in a sandbox that had repairs on, which the ladder answers for.
export type Carry = "carried" | "off-owed" | "left";

export interface CarryDeps {
    readonly daemon: Pick<PipelinesDaemon, "placeOwnJob">;
    readonly store: Pick<RepairStore, "jobCarried" | "markJobCarried">;
    readonly logger: Logger;
    // The extension's stored settings (`api.settings.get`).
    readonly stored: ExtensionServerApi["settings"]["get"];
}

/** Carries the `autoRepair` setting onto the repair job, once per sandbox. Never throws: a failure is logged and leaves
 *  no mark, so the next activation tries again. */
export const carryAutoRepair = async ({ daemon, store, logger, stored }: CarryDeps): Promise<Carry> => {
    // Unknown until the settings are read: held as off, since only a setting read as on may start a repair.
    let off = true;
    try {
        if (await store.jobCarried()) {
            return "carried";
        }
        off = (await stored())[AUTO_REPAIR] === false;
        await daemon.placeOwnJob(off ? { job: PIPELINE_REPAIR } : { job: PIPELINE_REPAIR, beside: PIPELINE_FIX });
        await store.markJobCarried();
        logger.info({ job: PIPELINE_REPAIR, off }, "ci repair: the autoRepair setting was carried onto the Main CI repair job");
        return "carried";
    } catch (error) {
        logger.warn(
            { job: PIPELINE_REPAIR, off, err: errorMessage(error) },
            "ci repair: the autoRepair setting could not be carried onto the Main CI repair job; the next activation tries again",
        );
        return off ? "off-owed" : "left";
    }
};

export interface RepairSwitchDeps {
    readonly daemon: Pick<PipelinesDaemon, "jobs">;
    readonly logger: Logger;
    // The carry, which every answer waits for.
    readonly carried: Promise<Carry>;
}

/** Whether main's repair starts by itself now: the `pipeline-repair` job is on a rung of the model ladder, read from the
 *  daemon and kept for a few seconds. Off while an `autoRepair` the owner switched off has not been carried. A read that
 *  fails answers what the last one said, and throws when there was none. */
export const repairSwitch = ({ daemon, logger, carried }: RepairSwitchDeps): (() => Promise<boolean>) => {
    let memo: { readonly at: number; readonly answer: Promise<boolean> } | undefined;
    let last: boolean | undefined;
    const read = async (): Promise<boolean> => {
        if ((await carried) === "off-owed") {
            return false;
        }
        try {
            last = jobOnLadder(await daemon.jobs(), PIPELINE_REPAIR);
            return last;
        } catch (error) {
            // Not kept: the next ask reads again.
            memo = undefined;
            if (last === undefined) {
                throw error;
            }
            logger.warn({ job: PIPELINE_REPAIR, err: errorMessage(error) }, "ci repair: where the Main CI repair job sits could not be read; its last answer stands");
            return last;
        }
    };
    return () => {
        const now = Date.now();
        if (memo === undefined || now - memo.at >= memoMs) {
            memo = { at: now, answer: read() };
        }
        return memo.answer;
    };
};

export interface ClaimDeps {
    readonly daemon: Pick<PipelinesDaemon, "claimMainLines">;
    readonly logger: Logger;
    readonly repairOnLadder: () => Promise<boolean>;
}

/** The claim on main lines' failures (POST /ci/main-lines/claim), which follows the switch: this extension's while the
 *  repair job is on a rung, so no `ci` automation listening on every branch starts a second agent on main, and every
 *  such automation's while it is on none. Each call asks the switch and tells the daemon only when the answer is not
 *  what it was last told: the first call of an activation always, then whenever the job moved on or off a rung. Nothing
 *  announces that move, so the backend calls this at each frame of the CI feed and each settled run: a failing run's own
 *  frames while it is still going bring the claim up to date before its failure arrives. */
export const mainLinesClaim = ({ daemon, logger, repairOnLadder }: ClaimDeps): (() => Promise<void>) => {
    // One at a time: two frames at once must not both send the same claim.
    const serially = serialLock();
    let claimed: boolean | undefined;
    return () =>
        serially(async () => {
            const on = await repairOnLadder();
            if (on === claimed) {
                return;
            }
            await daemon.claimMainLines(on);
            claimed = on;
            logger.info({ claimed: on }, "ci repair: main lines' failures claimed as the Main CI repair job is placed");
        });
};

/** Test seam: how long an answer is kept. */
export const resetRepairSwitch = (options: { readonly memoMs?: number } = {}): void => {
    memoMs = options.memoMs ?? MEMO_MS;
};
