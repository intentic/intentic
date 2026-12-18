import type { LeftOpen, LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";

/** How the dock counts an item: a person's call, work the agent did not do (an unsorted line too), or a rollout. */
export type LeftOpenGroup = `owner` | `work` | `rollout`;

export interface LeftOpenLine {
    /** What the line lists, in the closing's order with rollouts last; none when the line is not drawn. */
    readonly items: readonly LeftOpenItem[];
    /** The rollouts the pane's Landed line tells instead (empty unless it holds them). */
    readonly rollouts: readonly LeftOpenItem[];
    /** Its count by group, in the order the line says them: what calls the reader first. */
    readonly counts: readonly { readonly group: LeftOpenGroup; readonly count: number }[];
    /** Whether anything it lists is the reader's to act on, rather than news that happens by itself (`leftOpenCalls`). */
    readonly calls: boolean;
}

const ORDER = [`owner`, `work`, `rollout`] as const satisfies readonly LeftOpenGroup[];

const groupOf = (item: LeftOpenItem): LeftOpenGroup => item.kind ?? `work`;

/**
 * What the dock's "Left open" line lists, and what it leaves to the Landed line. A rollout is finished work waiting on a
 * deploy, about the change that line commits and pushes, so while that line is drawn it says them and this one lists
 * only what asks something of the reader. Once it is gone they come back here, last.
 */
export const leftOpenLine = (leftOpen: LeftOpen | undefined, landedHoldsRollouts: boolean): LeftOpenLine => {
    const all = leftOpen?.items ?? [];
    const rollouts = all.filter((item) => groupOf(item) === `rollout`);
    const asks = all.filter((item) => groupOf(item) !== `rollout`);
    const items = landedHoldsRollouts ? asks : [...asks, ...rollouts];
    const counts = ORDER.map((group) => ({ group, count: items.filter((item) => groupOf(item) === group).length })).filter(({ count }) => count > 0);
    return { items, rollouts: landedHoldsRollouts ? rollouts : [], counts, calls: asks.length > 0 };
};
