import type { RuntimeDomain } from "@intentic/sandbox-contract/state/runtime-state";
import { staleQueryKeys } from "@intentic/sandbox-contract/state/workspace-state";
import { onRuntimeChange, publishRuntimeChange } from "../../seams/runtime-feed.js";
import { subscribeRepoChanges } from "../../workspace/watch/repo-watch.js";
import { subscribeTreeChanges, subscribeWorkspaceChanges } from "../../workspace/watch/workspace-watch.js";

// WHEN "NEEDS YOU" MOVED (needs-you.routes.ts): the one place that knows what the list stands on, said as the `needs-you`
// domain, so an editor or a phone drawing it listens to that alone. An AI account connected or removed says it for itself
// (account-files.ts, translator.routes.ts), and a hosted build on a timer while one runs.

const DOMAINS: ReadonlySet<RuntimeDomain> = new Set<RuntimeDomain>([
    "access-requests",
    "backup",
    "capabilities",
    "disk",
    "environment",
    "gpu-pause",
    "grants",
    "hosts",
    "messages",
    "sync",
    "update",
    "update-download",
]);

// What the list reads that a file under /work backs (workspace-state.ts names each file's reads).
const FILE_READS: ReadonlySet<string> = new Set(["capabilities", "environment", "extensions", "settings"]);

/** Whether a batch of workspace paths moves a file the list reads; no paths means any of them may have. */
export const filesMoveNeedsYou = (paths: readonly string[]): boolean => paths.length === 0 || staleQueryKeys(paths, []).some((key) => FILE_READS.has(key));

// The ref watch (git/remote/ref-watch.ts), handed in: git reaches this subsystem through netdisk and push, so it is not
// imported from here.
type RefChanges = (heard: (repos: readonly string[], conversations?: readonly string[]) => void) => () => void;

export const startNeedsYouPush = (subscribeRefChanges: RefChanges): (() => void) => {
    const moved = (): void => publishRuntimeChange("needs-you");
    const stops = [
        onRuntimeChange((domains) => {
            if (domains.some((domain) => DOMAINS.has(domain))) {
                moved();
            }
        }),
        subscribeWorkspaceChanges((paths) => {
            if (filesMoveNeedsYou(paths)) {
                moved();
            }
        }),
        // Work appearing at the top of the workspace, a repository cloned or gone, and a remote added or a commit made on
        // the main tree: what "no repository to push this work to" reads. A conversation's own commits move none of it.
        subscribeTreeChanges((delta) => {
            if (delta.dirs.some((dir) => dir.path === "")) {
                moved();
            }
        }),
        subscribeRepoChanges(moved),
        subscribeRefChanges((_repos, conversations) => {
            if (conversations === undefined) {
                moved();
            }
        }),
    ];
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};
