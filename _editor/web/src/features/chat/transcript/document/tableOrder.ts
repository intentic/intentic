import type { DocumentPartOf } from "@intentic/sandbox-contract/text/typed-document";

type Table = DocumentPartOf<"table">;
type Cell = Table["rows"][number][number];

export interface TableOrder {
    readonly column: number;
    readonly down: boolean;
}

/** Whether a column is of numbers, which stand to the right and are read biggest first. */
export const isNumeric = ({ rows }: Pick<Table, `rows`>, column: number): boolean =>
    rows.some((row) => typeof row[column] === `number`) && rows.every((row) => typeof (row[column] ?? null) !== `string`);

/** What a press on a column's name does: orders by it, then the other way around, then as it was written. */
export const nextOrder = (table: Pick<Table, `rows`>, order: TableOrder | undefined, column: number): TableOrder | undefined => {
    const first = isNumeric(table, column);
    if (order?.column !== column) {
        return { column, down: first };
    }
    return order.down === first ? { column, down: !first } : undefined;
};

const compare = (one: Cell, other: Cell): number =>
    typeof one === `number` && typeof other === `number`
        ? one - other
        : String(one).localeCompare(String(other), undefined, { numeric: true, sensitivity: `base` });

/** The rows in that order; one with nothing in the column is last whichever way it goes. */
export const orderedRows = ({ rows }: Pick<Table, `rows`>, order: TableOrder | undefined): Table[`rows`] =>
    order === undefined
        ? rows
        : rows.toSorted((one, other) => {
              const [mine, its] = [one[order.column] ?? null, other[order.column] ?? null];
              if (mine === null || its === null) {
                  return Number(mine === null) - Number(its === null);
              }
              return order.down ? -compare(mine, its) : compare(mine, its);
          });
