import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import { onScopeDispose, watch } from "vue";
import { whenIdle } from "../../../lib/whenIdle";
import { diffInHand } from "../../../models/changes/ahead/diffReads";
import { type ReviewRows, useDiffsAhead } from "../../../models/changes/ahead/useDiffsAhead";
import { leanNow } from "../../../workbench/window/lean";
import { onScreen } from "../../../workbench/window/onScreen";
import { loadEditorFor, readyDiff } from "./diffReady";

// A review's files made ready to open while its list is on screen: their diffs read (useDiffsAhead), the editor loaded
// beside that, then the likeliest of them read for the editor too, in the page's idle moments. A phone keeps the reading
// alone: its editor holds the page for half a second as it loads, and has its own moment for that
// (page/mobile/useEditorWarmth.ts).

// The code reader keeps 64 sides (health/codeAnalysisClient.ts); these leave room for the files opened meanwhile.
const READY_ROWS = 24;

const idle = (): Promise<void> => new Promise((resolve) => whenIdle(resolve, 1_000));

export const useReviewAhead = <Row>(review: ReviewRows<Row> & { readonly path: (row: Row) => string }) => {
    const ahead = useDiffsAhead(review);
    const readied = new WeakSet<FileDiff>();
    let pointed: Row | undefined;
    let going = false;
    let stopped = false;

    // The next file in hand and not readied yet: the one the pointer is on, then the likeliest press.
    const next = (): { readonly path: string; readonly body: FileDiff } | undefined => {
        const source = review.source();
        for (const row of [...(pointed === undefined ? [] : [pointed]), ...ahead.order().slice(0, READY_ROWS)]) {
            const body = diffInHand(source.query(row));
            if (body !== undefined && !readied.has(body)) {
                return { path: review.path(row), body };
            }
        }
        return undefined;
    };
    const ready = async (): Promise<void> => {
        if (going || leanNow()) {
            return;
        }
        going = true;
        // Not left to the first diff in hand: the editor takes longer to come than the diffs do.
        const likeliest = onScreen.value ? ahead.order()[0] : undefined;
        if (likeliest !== undefined) {
            await idle();
            loadEditorFor(review.path(likeliest));
        }
        // allow(product-polling): ends by itself, one file fewer to ready after each
        while (onScreen.value) {
            await idle();
            const file = stopped ? undefined : next();
            if (file === undefined) {
                break;
            }
            readied.add(file.body);
            await readyDiff(file.path, file.body);
        }
        going = false;
    };
    watch([ahead.landed, review.rows, onScreen], () => void ready(), { immediate: true });
    onScopeDispose(() => {
        stopped = true;
    });

    return {
        /** The pointer, or the focus, came to a row. */
        near: (row: Row): void => {
            pointed = row;
            ahead.near(row);
        },
        away: ahead.away,
    };
};
