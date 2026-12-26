import { errorMessage } from "@intentic/base/errors";
import type { WorkspaceTree } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";

// The watch thread's one line (workspace-watch-worker.ts): batches, rebuilds and asks in arrival order, so an answer
// never shows half of a batch. An ask for the tree joins the view at the line's tail while nothing that can move the
// tree has been queued behind it: a view of its own would be taken of exactly the same tree, so it is the same answer.
// Right after a boot every reloading tab's ask waits behind the first listing, and each then had its own copy of the
// whole tree made, one after another, by the thread that also re-lists every batch.

/* WHILE EVERYTHING IS LISTED AGAIN, THE TREE THERE IS, IS THE ANSWER (2026-12-26). A rebuild makes the new tree beside the
   one held and swaps it in at its end, so what is held stands whole all the while, and what the swap moves is announced
   as a delta from exactly the generation an ask was given. Waited for, a rebuild was seconds of an empty file list, and
   several queued behind one another (a land, then the next) were eight to eleven. A batch is re-listed in place, folder by
   folder: an ask still waits for that, which is milliseconds. */
export interface ViewQueue {
    // Queues a step that can move the tree (a batch re-listed, the watch closing); `whole` for one that leaves the tree
    // held as it is until it swaps another in (everything listed again).
    readonly change: <T>(step: () => Promise<T> | T, how?: "in-place" | "whole") => Promise<T>;
    // The tree as it stands after every change queued before this ask, or as held while a `whole` change is under way.
    readonly view: () => Promise<WorkspaceTree>;
    // Settles once everything queued before it has, moving nothing.
    readonly settled: () => Promise<void>;
}

// `first` heads the line; a step that fails is said through `failed` and never stops the ones behind it.
export const viewQueue = (first: Promise<unknown>, take: () => WorkspaceTree, failed: (message: string) => void): ViewQueue => {
    let queue: Promise<unknown> = first.catch((error: Error) => failed(errorMessage(error)));
    const after = <T>(step: () => Promise<T> | T): Promise<T> => {
        const done = queue.then(step);
        queue = done.catch((error: Error) => failed(errorMessage(error)));
        return done;
    };
    // The view at the tail, until a change is queued behind it; a view that failed is not shared.
    let tail: Promise<WorkspaceTree> | undefined;
    // A whole change is under way, and the view of the tree held meanwhile once somebody asked: the same for every ask.
    let whole: { held?: Promise<WorkspaceTree> } | undefined;
    const wholly = async <T>(step: () => Promise<T> | T): Promise<T> => {
        whole = {};
        try {
            return await step();
        } finally {
            whole = undefined;
        }
    };
    return {
        change: (step, how = "in-place") => {
            tail = undefined;
            return after(how === "whole" ? () => wholly(step) : step);
        },
        view: () => {
            if (whole !== undefined) {
                return (whole.held ??= (async () => take())());
            }
            if (tail === undefined) {
                const taking = after(take);
                tail = taking;
                // every asker gets the failure through the view itself; this only stops it being shared.
                void taking.catch(() => {
                    if (tail === taking) {
                        tail = undefined;
                    }
                });
            }
            return tail;
        },
        settled: () => after(() => undefined),
    };
};
