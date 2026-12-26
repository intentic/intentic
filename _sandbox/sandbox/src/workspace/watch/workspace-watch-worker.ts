import { parentPort, workerData } from "node:worker_threads";
import { errorMessage } from "@intentic/base/errors";
import type { WorkspaceTreeDelta } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import type { Logger } from "pino";
import { post, serveCalls } from "@intentic/base/worker-calls";
import { createResidentTree } from "../files/resident-tree.js";
import { createTreeHeal } from "./tree-heal.js";
import { viewQueue } from "./view-queue.js";
import { createWorkspaceWatch, type WatchAsk, type WatchNews } from "./workspace-watch.js";

/* The recursive watcher's owner, and the resident tree's: every batch is re-listed here, off the daemon's loop. */
const port = parentPort;
if (port === null) {
    throw new Error("workspace watch worker requires a parent port");
}
const { root } = workerData as { root: string };

// A watcher can miss what a link's target did, or an event it dropped under load; listing everything again heals the
// tree of either: at once after a watcher error, and this long after activity (tree-heal.ts), never on an idle tree.
const RECONCILE_MS = 600_000;

const news = (message: WatchNews): void => post(port, { news: message });
const report = (error: unknown): void => news({ kind: "error", message: errorMessage(error) });
const tree = createResidentTree(root);
const announce = (delta: WorkspaceTreeDelta | undefined): void => {
    if (delta !== undefined) {
        news({ kind: "tree", delta });
    }
};

// The heal's re-listing joins the queue like any batch; `queue` is bound below, before anything can fire it.
const heal = createTreeHeal(() => void queue.change(async () => announce(await tree.rebuild()), "whole"), RECONCILE_MS);
const watcher = createWorkspaceWatch(root, {
    warn: ({ err }: { err: unknown }) => {
        report(err);
        heal.dropped();
    },
} as unknown as Logger);

// Batches and asks in arrival order (view-queue.ts); the first waits for the first listing and the armed watcher both,
// so a change made after any answer is one the tree will hear of.
const queue = viewQueue(Promise.all([tree.ready, watcher.ready]), () => tree.view(), (message) => news({ kind: "error", message }));
watcher.subscribe((paths) => {
    news({ kind: "paths", paths });
    heal.active();
    // Too many to name is answered by listing everything again.
    void queue.change(async () => announce(await tree.apply(paths)), paths.length === 0 ? "whole" : "in-place");
});
serveCalls<WatchAsk & { readonly id: number }>(port, (ask) => {
    switch (ask.kind) {
        case "view":
            return queue.view();
        case "close":
            return queue.change(async () => {
                heal.stop();
                await watcher.close();
            });
        case "ready":
            return queue.settled();
        case "written":
            heal.active();
            return queue.change(async () => announce(await tree.apply(ask.paths)));
    }
});

port.on("close", () => void watcher.close());
