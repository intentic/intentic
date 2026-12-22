import { type LeftOpen, leftOpenAsks, type LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";

/** How the dock counts an item: a person's call, or work the agent did not do (an unsorted line too). */
export type LeftOpenGroup = `owner` | `work`;

export interface LeftOpenLine {
    /** What the line lists, in the closing's order; none when the line is not drawn. */
    readonly items: readonly LeftOpenItem[];
    /** Its count by group, in the order the line says them: what calls the reader first. */
    readonly counts: readonly { readonly group: LeftOpenGroup; readonly count: number }[];
}

const ORDER = [`owner`, `work`] as const satisfies readonly LeftOpenGroup[];

const groupOf = (item: LeftOpenItem): LeftOpenGroup => (item.kind === `owner` ? `owner` : `work`);

/** What the dock's "Left open" line lists: never a rollout, which an older sandbox still sends (`leftOpenAsks`). */
export const leftOpenLine = (leftOpen: LeftOpen | undefined): LeftOpenLine => {
    const items = leftOpenAsks(leftOpen)?.items ?? [];
    const counts = ORDER.map((group) => ({ group, count: items.filter((item) => groupOf(item) === group).length })).filter(({ count }) => count > 0);
    return { items, counts };
};
