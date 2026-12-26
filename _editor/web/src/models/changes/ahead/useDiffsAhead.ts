import { onScopeDispose, type Ref, ref, watch } from "vue";
import { leanNow } from "../../../workbench/window/lean";
import { onScreen } from "../../../workbench/window/onScreen";
import { aheadOrder } from "./aheadOrder";
import { diffInHand, type DiffSource, readDiffAhead, readLot, worthReading } from "./diffReads";

// Reads a review's diffs while its list is on screen, before any is pressed, so a press finds its file here. This is the
// screen's own read, not background work: the app's background loader (shell/prefetch) stands aside while anything is
// fetching or any conversation is streaming, which on a sandbox where agents work is nearly always, and got through
// about one diff in ten seconds (2026-12-26). It covers the reviews not on screen; this one never waits its turn.

// The rows likeliest to be pressed come first and few, so that they are here soon; the rest follow in larger lots.
const FIRST_LOT = 8;
const LOT = 24;
// Lots under way at once: the second starts on the rest while the first few are read.
const LANES = 2;

// Rows read ahead of one review, and how much text: past either, a row is read as the pointer comes to it.
const AHEAD_ROWS = 120;
const LEAN_AHEAD_ROWS = 24;
const AHEAD_CHARS = 16 * 1024 * 1024;

// How long a pointer rests on a row before it is read: one crossing the list on its way elsewhere asks for nothing.
const REST_MS = 40;

export interface ReviewRows<Row> {
    /** Every row as the list draws it, top to bottom. */
    readonly rows: () => readonly Row[];
    /** Where the open file stands among them. */
    readonly open: () => number | undefined;
    readonly weight: (row: Row) => number;
    readonly source: () => DiffSource<Row>;
}

export interface DiffsAhead<Row> {
    /** The rows worth having ready, the likeliest press first. */
    readonly order: () => readonly Row[];
    /** Moves each time more of them are in hand. */
    readonly landed: Readonly<Ref<number>>;
    /** The pointer came to a row, or left one. */
    readonly near: (row: Row) => void;
    readonly away: () => void;
}

export const useDiffsAhead = <Row>({ rows, open, weight, source }: ReviewRows<Row>): DiffsAhead<Row> => {
    const landed = ref(0);
    let first = true;
    let lanes = 0;
    let stopped = false;

    const order = (): readonly Row[] => aheadOrder(rows(), { open: open(), weight, limit: leanNow() ? LEAN_AHEAD_ROWS : AHEAD_ROWS });

    // The next rows one request can carry: those of the first row still to read, in order.
    const nextLot = (from: DiffSource<Row>): readonly Row[] => {
        const lot: Row[] = [];
        let chars = 0;
        for (const row of order()) {
            const query = from.query(row);
            const body = diffInHand(query);
            chars += (body?.before?.length ?? 0) + (body?.after?.length ?? 0);
            if (chars > AHEAD_CHARS || lot.length === (first ? FIRST_LOT : LOT)) {
                break;
            }
            if (worthReading(query) && (lot[0] === undefined || from.lot(lot[0]) === from.lot(row))) {
                lot.push(row);
            }
        }
        return lot;
    };

    const wanted = (): boolean => !stopped && onScreen.value;

    // One lot after another until nothing is left, or one came to nothing: the next change to the list starts again.
    const read = async (): Promise<void> => {
        lanes += 1;
        // allow(product-polling): ends by itself, a request a lap and one fewer lot to read after each
        while (wanted()) {
            const from = source();
            const lot = from.lots() === undefined ? [] : nextLot(from);
            if (lot.length === 0) {
                break;
            }
            first = false;
            const answered = await readLot(from, lot);
            landed.value += 1;
            if (!answered) {
                break;
            }
        }
        lanes -= 1;
    };

    watch(
        [rows, open, onScreen, source],
        () => {
            for (let free = LANES - lanes; free > 0; free -= 1) {
                void read();
            }
        },
        { immediate: true, flush: `post` },
    );

    let resting: ReturnType<typeof setTimeout> | undefined;
    const away = (): void => clearTimeout(resting);
    const near = (row: Row): void => {
        away();
        resting = setTimeout(() => {
            void readDiffAhead(source().query(row)).then(() => (landed.value += 1));
        }, REST_MS);
    };
    onScopeDispose(() => {
        stopped = true;
        away();
    });

    return { order, landed, near, away };
};
