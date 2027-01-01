import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { type OperationNotice, operationKey } from "@intentic/extension-api";
import { host } from "../host";
import { t } from "../i18n.js";
import { postOpening } from "../postText";
import { reasonOf } from "./usePostEdit";

// GOING ON WITH EVERYTHING ONE WALL STOPPED, AS ONE RUN OF THE WINDOW'S LEDGER (`api.operations`): a yes to each, one write an
// item. Looped in the card, the writes went on from a card nobody would draw again once the reader had gone to the agent's
// chat, and one that was refused said so there. As a run they go on whether or not the card is open, a card opened meanwhile
// finds it running and offers no second one, and how it ended is said on the card, or as a receipt when none is open.

/** How far a run has got, for a card drawing it. */
export interface ContinueProgress {
    readonly done: number;
    readonly of: number;
}

/** One run at a time to a wall, by the id of the first item it stopped, which is its card's. */
export const CONTINUE = operationKey<number, OperationNotice, ContinueProgress>()((first: string) => `continue/${first}`);

// One line a row, a confirm list or a refusal names an item by.
export const headlineOf = (item: ApprovalSummary): string => (item.kind === `post` ? postOpening(item) : item.summary);

/**
 * Says yes to every item in `items` (a snapshot: each write takes one out of the list it came from), then runs `reread`, the
 * queue's re-read. Every item is written even when one is refused; the refusals are the run's failure.
 */
export const continueAll = async (items: readonly [ApprovalSummary, ...ApprovalSummary[]], reread: () => Promise<void>): Promise<void> => {
    const count = items.length;
    await host().operations.start(CONTINUE(items[0].id), {
        what: t(`bulk.approving`, { count }, count),
        tag: `continue`,
        progress: { done: 0, of: count },
        failed: t(`approvalsView.couldntApproveEverything`),
        done: (written) => t(`bulk.approved`, { count: written }, written),
        task: async (report) => {
            const refused: string[] = [];
            await Promise.all(
                items.map(async (item) => {
                    try {
                        await host().sandbox.rpc.approvals.upsert({ ...item, status: `approved` });
                    } catch (error) {
                        refused.push(t(`bulk.refusedItem`, { item: headlineOf(item), reason: reasonOf(error instanceof Error ? error : undefined) ?? t(`approvalsView.couldntUpdateIt`) }));
                    } finally {
                        report.progress((was) => ({ done: (was?.done ?? 0) + 1, of: count }));
                    }
                }),
            );
            void reread();
            if (refused.length > 0) {
                throw new Error(refused.join(`\n`));
            }
            return count;
        },
    });
};
