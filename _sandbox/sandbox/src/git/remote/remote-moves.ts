import { subscribeRepoChanges } from "../../workspace/watch/repo-watch.js";
import { subscribeRefChanges } from "./ref-watch.js";

/**
 * Calls `listener` on whatever can change which workspace repos have a remote: a repo made, cloned or removed (the repo
 * set, repo-watch.ts), and a repo's refs or config moving (ref-watch.ts), since a remote added, removed or repointed
 * writes the config. A batch that moved only conversations' own refs (an agent's commit, its parking) touched no config
 * and is passed over. Answers the stop.
 */
export const onReposOrRemotesMoved = (listener: () => void): (() => void) => {
    const stops = [
        subscribeRepoChanges(() => listener()),
        subscribeRefChanges((_repos, conversations) => {
            if (conversations === undefined) {
                listener();
            }
        }),
    ];
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};
