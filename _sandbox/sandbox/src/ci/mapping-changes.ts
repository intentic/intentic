import { capabilitiesDocument } from "../capabilities/capabilities-store.js";
import { onReposOrRemotesMoved } from "../git/remote/remote-moves.js";
import { subscribeWorkspaceChanges } from "../workspace/watch/workspace-watch.js";

/* WHAT CAN MOVE THE REPOS CI MAPS (2026-12-07). A hook pass maps each workspace repo whose remote lands on a connected
   forge account (projects.ts). What changes that mapping is told by an event of its own, so the hook reconciler hears it
   at once instead of reading the forge every ten minutes on a sandbox that maps nothing:
   - the connections manifest written: an account connected, dropped, or moved to another host (the workspace watcher;
     an empty batch is one too large to list, which may hold it);
   - a repo made or removed, or a remote added, removed or repointed (git/remote/remote-moves.ts). */

/** Calls `changed` on every event that may have moved the mapping; answers the stop. */
export const onCiMappingChange = (changed: () => void): (() => void) => {
    const stops = [
        subscribeWorkspaceChanges((paths) => {
            if (paths.length === 0 || paths.includes(capabilitiesDocument.path)) {
                changed();
            }
        }),
        onReposOrRemotesMoved(changed),
    ];
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};
