// Which of a review's rows to read before they are pressed, the likeliest press first. Pure, over the rows as the list
// draws them. A reader goes to one of three places next: on from the file they have open, from the top of the list down,
// or to whatever changed the most. Nothing says which a given reader does, so the top and the heaviest take turns, and
// the first few reads cover both; past those the order matters little, since the rest follow within a moment.

// Around the open file, by its distance down the list: the two after it, the one before, then one more on.
const BESIDE_OPEN = [0, 1, 2, -1, 3] as const;

export interface AheadOf<Row> {
    /** Where the open file stands in the list; undefined with none open. */
    readonly open?: number | undefined;
    /** How much of the file changed. */
    readonly weight: (row: Row) => number;
    readonly limit: number;
}

export const aheadOrder = <Row>(rows: readonly Row[], { open, weight, limit }: AheadOf<Row>): readonly Row[] => {
    const order = new Set<Row>();
    const take = (row: Row | undefined): void => {
        if (row !== undefined && order.size < limit) {
            order.add(row);
        }
    };
    if (open !== undefined) {
        for (const step of BESIDE_OPEN) {
            take(rows[open + step]);
        }
    }
    const heaviest = rows.toSorted((left, right) => weight(right) - weight(left));
    for (const [at, row] of rows.entries()) {
        take(row);
        take(heaviest[at]);
    }
    return [...order];
};
