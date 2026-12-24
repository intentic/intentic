import { STATE_DIR } from "@intentic/constants";
import { batchMatters, gitMatters } from "./batch-relevance.js";

// The daemon's own state churn must not reach the reactions that re-read git: what the watcher delivered in a 20 s
// sample with seven sessions running held no code at all.
const DAEMON_CHURN = [
    `${STATE_DIR}/records/artifacts/browser/page-2026-10-08T20-41-12.png`,
    `${STATE_DIR}/local/privacy-log.json`,
    `${STATE_DIR}/local/.privacy-log.json.55.3275.tmp`,
    `${STATE_DIR}/records/extension-usage.json`,
    // Authored, but not versioned.
    `${STATE_DIR}/config/docs/index.json`,
];

test.each([
    [DAEMON_CHURN, false],
    [[...DAEMON_CHURN, "intentic/_sandbox/sandbox/src/main.ts"], true],
    // Tracked config is versioned.
    [[`${STATE_DIR}/config/settings.json`], true],
    // An empty batch names nothing, so it may hold anything.
    [[], true],
])("a batch of %p moves git: %p", (paths, moves) => {
    expect(batchMatters(paths, gitMatters)).toBe(moves);
});
