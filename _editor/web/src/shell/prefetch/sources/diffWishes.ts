import { type DiffSource, readLot, worthReading } from "../../../models/changes/ahead/diffReads";
import { queryClient } from "../../../lib/queryPersistence";
import type { WarmBand, WarmTask } from "../warmPlan";
import { warmQuery } from "../warmQuery";

// A review's diffs as wishes for the background loader: one wish a lot, since the loader reads one wish at a time with a
// gap after each, and on a sandbox where agents work it may wait ten seconds for its turn. A review on screen does not
// wait for this (models/changes/ahead/useDiffsAhead.ts).

const LOT = 24;
// Asks a lot may take: an answer stops early once it is full, and the files past it are asked for again.
const MAX_ASKS = 4;

const lotsOf = <Row>(rows: readonly Row[], source: DiffSource<Row>): readonly (readonly Row[])[] => {
    const byName = new Map<string, Row[]>();
    for (const row of rows) {
        const name = source.lot(row);
        byName.set(name, [...(byName.get(name) ?? []), row]);
    }
    return [...byName.values()].flatMap((named) => Array.from({ length: Math.ceil(named.length / LOT) }, (_, at) => named.slice(at * LOT, (at + 1) * LOT)));
};

// Named by the versions it asks for, so a lot read once and since let go of by the cache is left alone, as every wish is,
// until one of its files changes.
const lotWish = <Row>(name: string, band: WarmBand, rows: readonly Row[], source: DiffSource<Row>): WarmTask => {
    const queries = rows.map((row) => source.query(row));
    const missing = (): readonly Row[] => rows.filter((_row, at) => worthReading(queries[at]!));
    return {
        key: `${name}:${queries.map(({ queryKey }) => JSON.stringify(queryKey.slice(1))).join(`,`)}`,
        band,
        have: () => missing().length === 0,
        cached: () => queries.some((query) => worthReading(query) && queryClient.getQueryState(query.queryKey) !== undefined),
        read: async () => {
            for (let ask = 0; ask < MAX_ASKS && missing().length > 0; ask += 1) {
                if (!(await readLot(source, missing()))) {
                    throw new Error(`the diffs asked for ahead did not come`);
                }
            }
        },
    };
};

export const diffWishes = <Row extends { readonly path: string }>(
    name: string,
    band: WarmBand,
    rows: readonly Row[],
    source: DiffSource<Row>,
): readonly WarmTask[] =>
    source.lots() === undefined
        ? rows.map((row) => warmQuery(`${name}:${JSON.stringify(source.query(row).queryKey.slice(1))}`, band, source.query(row)))
        : lotsOf(rows, source).map((lot) => lotWish(name, band, lot, source));
