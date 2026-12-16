import type { ApprovalSummary, ApprovalUpsert } from "@intentic/sandbox-contract/schemas/approvals";
import { type OperationNotice, operationKey } from "@intentic/extension-api";
import { host } from "../host";
import { t } from "../i18n.js";
import { flushOpenPost, reasonOf } from "./usePostEdit";

// APPROVE ALL AND HOLD BACK ALL, AS ONE RUN OF THE WINDOW'S LEDGER (`api.operations`). Each is one write per item, and the
// reader presses Hold back all with posts counting down to go out, then goes to read the agent's chat. Looped in the
// page, the writes went on from a page nobody would draw again, and one that was refused said so there: a post the owner
// meant to hold went out, and nothing said it. As a run, the writes go on whether or not the queue is open, a queue opened
// meanwhile finds it running and offers no second one, and how it ended is said on the queue, or as a receipt when no
// queue is open to say it.

export type BulkVerb = `approve` | `hold`;

/** How far a run has got, for a queue drawing it. */
export interface BulkProgress {
    readonly done: number;
    readonly of: number;
}

/** One bulk run at a time: a hold-back and an approve-all of the same queue would undo each other. */
export const BULK = operationKey<number, OperationNotice, BulkProgress>()(() => `bulk`);

// One line a confirm list or a refusal names an item by: a post's title or opening line, an action's summary.
export const headlineOf = (item: ApprovalSummary): string => (item.kind === `post` ? (item.title ?? item.content.split(`\n`)[0] ?? item.id) : item.summary);

// What each verb writes: a re-post of the whole item with its status changed. Holding back clears `scheduledAt` with the
// status: it's a deadline the daemon wrote, and re-approving a held item without clearing it would fire instantly.
const changeOf = (verb: BulkVerb, item: ApprovalSummary): ApprovalUpsert =>
    verb === `approve` ? { ...item, status: `approved` } : { ...item, status: `proposed`, scheduledAt: undefined };

/**
 * Approves, or holds back, every item in `items` (a snapshot: each write moves a row out of the list it was taken from),
 * then runs `reread`, the queue's re-read. Every item is written even when one is refused; the refusals are the run's
 * failure. Approving first sends the words still waiting under the caret, so it cannot publish the pre-edit text.
 */
export const startBulk = async (verb: BulkVerb, items: readonly ApprovalSummary[], reread: () => Promise<void>): Promise<void> => {
    const count = items.length;
    await host().operations.start(BULK(), {
        what: verb === `approve` ? t(`bulk.approving`, { count }, count) : t(`bulk.holdingBack`, { count }, count),
        tag: verb,
        progress: { done: 0, of: count },
        failed: verb === `approve` ? t(`approvalsView.couldntApproveEverything`) : t(`approvalsView.couldntHoldBack`),
        done: (written) => (verb === `approve` ? t(`bulk.approved`, { count: written }, written) : t(`bulk.heldBack`, { count: written }, written)),
        task: async (report) => {
            if (verb === `approve` && !(await flushOpenPost())) {
                throw new Error(t(`approvalsView.couldntSaveChanges`));
            }
            const refused: string[] = [];
            await Promise.all(
                items.map(async (item) => {
                    try {
                        await host().sandbox.rpc.approvals.upsert(changeOf(verb, item));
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
