import { ignoreWalk } from "../ignore-tree.js";
import type { Scenario } from "../scenario.js";

// V8 spends one walk's worth of instructions again, once, on optimizing the cached path: on the 2nd walk under Node 26 and
// the 7th under Node 24 (2026-12-29). Counted after both, the walk is the cache's cost alone.
const WALKS_BEFORE = 8;

export const scenario: Scenario = {
    what: "the same ignore check on a repeat walk, where the compiled matchers and their per-path answers are already cached",
    covers: ["_shared/workspace-ignore/src/index.ts#makeScope"],
    setup: () => {
        const walk = ignoreWalk();
        for (let walks = 0; walks < WALKS_BEFORE; walks++) {
            walk();
        }
        return walk;
    },
};
