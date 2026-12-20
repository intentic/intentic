import type { NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { runDeviceCommand } from "../../../../models/sandbox/devices/useDevices";
import { operationKey, type OperationStart, type OperationView, runOperation, useOperation } from "../../../../workbench/operations/operations";
import { type DevRebuildRun, rebuildRunning, type SwapPolicy } from "./devRebuildRun";
import { askSwapWhenIdle, swapWhenIdleAsked, withdrawSwapWhenIdle } from "./useDevSwapWhenIdle";

// THE REBUILD'S LEVERS: when the restart lands (as soon as it is built, once no agent is mid-turn, when the owner says)
// and Cancel. Each is a ledger run under the rebuild's slug (`environment/dev-rebuild/<slug>/policy`, `…/cancel`), not
// the card's: the timing picked in the confirmation is laid once the build is under way, by the start itself
// (useDevRebuild.ts), when the card that asked may already be gone with the Environment section; a refusal then still
// reaches the reader as a receipt, and every window holds the same picker and Cancel while one is out.

export const REBUILD_POLICY = operationKey<void, NoticeModel, SwapPolicy>()((slug: string) => `environment/dev-rebuild/${slug}/policy`);
const REBUILD_CANCEL = operationKey<void>()((slug: string) => `environment/dev-rebuild/${slug}/cancel`);

// One of the rebuild's levers on the machine; the machine's own sentence, thrown, when it said no.
const pull = async (hostId: string, command: `dev-rebuild-hold` | `dev-rebuild-release` | `dev-rebuild-cancel`): Promise<void> => {
    const result = await runDeviceCommand(hostId, command);
    if (!result.ok) {
        throw new Error(result.message);
    }
};

// Drawn at once, and put back if the machine says no: the log's next read says the same thing a few seconds later.
const setHold = async (run: DevRebuildRun, hostId: string, held: boolean): Promise<void> => {
    const before = run.hold;
    run.hold = held;
    try {
        await pull(hostId, held ? `dev-rebuild-hold` : `dev-rebuild-release`);
    } catch (error) {
        run.hold = before;
        throw error;
    }
};

/** What a lever's refusal says on the card: the machine's own sentence where it gave one. */
export const leverTrouble = (failure: NoticeModel | undefined): string | undefined => failure?.detail ?? failure?.title;

// What a lever answers its caller: undefined when it took, else the sentence the card shows.
const sentenceOf = async <P>(started: Promise<OperationStart<void, NoticeModel, P>>): Promise<string | undefined> => {
    const ended = await started;
    return ended.kind === `refused` ? undefined : leverTrouble(ended.run.failure);
};

/**
 * Sets when the restart lands. The sandbox's wait owns the hold while it is asked for, so leaving "once no agent is
 * mid-turn" withdraws it first; the machine's hold file is then set to what was picked. A second pick while one is out
 * is refused. Answers the refusal's sentence, or undefined when it took. `refusal` heads that sentence's receipt where
 * the press was not a pick of timing (Restart now).
 */
export const setSwapPolicy = (slug: string, run: DevRebuildRun, hostId: string, next: SwapPolicy, refusal?: string): Promise<string | undefined> =>
    sentenceOf(
        runOperation(REBUILD_POLICY(slug), {
            what: t(`sandbox.devRebuild.settingRestart`),
            tag: next,
            progress: next,
            // The card draws the timing as picked; only a refusal is worth a receipt.
            quietWhen: () => true,
            failed: (error) => noticeFrom(error, refusal ?? t(`sandbox.devRebuild.restartNotSet`)),
            task: async () => {
                // "Once no agent is mid-turn" is the sandbox's to keep: it knows who is mid-turn, and is still there
                // when this page is closed.
                if (next === `idle`) {
                    await askSwapWhenIdle(hostId);
                    return;
                }
                if (swapWhenIdleAsked()) {
                    await withdrawSwapWhenIdle();
                }
                await setHold(run, hostId, next === `manual`);
            },
        }),
    );

/**
 * Stops the build, before the swap only: withdraws a wait for idle first, then asks the machine, and reads the log
 * again at once (`readAgain`) rather than in four seconds, since the cancelled mark is the card's answer. Answers the
 * machine's sentence when it refused (the swap had begun), or undefined when it took.
 */
export const cancelRebuild = (slug: string, run: DevRebuildRun, hostId: string, readAgain: () => void): Promise<string | undefined> =>
    sentenceOf(
        runOperation(REBUILD_CANCEL(slug), {
            what: t(`sandbox.devRebuild.cancelling`),
            quietWhen: () => true,
            failed: (error) => noticeFrom(error, t(`sandbox.devRebuild.notCancelled`)),
            task: async () => {
                if (swapWhenIdleAsked()) {
                    await withdrawSwapWhenIdle();
                }
                await pull(hostId, `dev-rebuild-cancel`);
                if (rebuildRunning(run.phase)) {
                    readAgain();
                }
            },
        }),
    );

/** The card's door to the levers: whether each is out, the timing being set, and the newest refusal of each. */
export interface RebuildLevers {
    readonly policy: OperationView<void, NoticeModel, SwapPolicy>;
    readonly cancel: OperationView<void, NoticeModel>;
}

export const useRebuildLevers = (slug: () => string): RebuildLevers => ({
    policy: useOperation(() => REBUILD_POLICY(slug())),
    cancel: useOperation(() => REBUILD_CANCEL(slug())),
});
