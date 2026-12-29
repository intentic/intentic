import type { ViewBadge } from "@intentic/extension-api";
import { t } from "@intentic/ui/i18n";
import { type RunLane, runningCount } from "./runLanes";

// THE APPS TILE'S BADGE on the rail, read off the same lanes the Apps view draws (runLanes.ts), so the tile and the page
// it opens never disagree. Pure: lanes in, badge out.
//   - A program that stopped with an error on a computer is the one thing owed: its count in danger, like a failing
//     run on any other tile.
//   - Otherwise what is going is an inventory, nothing owed: its count, neutral.
//   - A build, push or launch still going is work in flight: counted with what runs, since it is a row beside it, and the
//     tile's turning mark, whichever count it wears.
// THE SAME CHIP LEADS FROM THE TILE TO THE ROW (2026-12-28, the owner): the index beside the lanes and the headings over
// them wear it for their part of the lanes, so each number there is a part of the tile's and is how many rows it heads.
// Programs with a window (the docks) are in none of these counts: open, they are a point.

const inState = (lanes: readonly RunLane[], ...states: readonly string[]): number =>
    lanes.reduce((sum, lane) => sum + lane.active.filter((item) => states.includes(item.state)).length, 0);

/** What fell over on these lanes. */
export const failedBadgeOf = (lanes: readonly RunLane[]): ViewBadge | undefined => {
    const failed = inState(lanes, `failed`);
    return failed === 0 ? undefined : { count: failed, tone: `danger`, tooltip: t(`run.badge.failed`, { count: failed }, failed) };
};

/** What is up on these lanes, or on its way. */
export const goingBadgeOf = (lanes: readonly RunLane[]): ViewBadge | undefined => {
    const up = runningCount(lanes);
    const starting = inState(lanes, `starting`);
    if (up + starting === 0) {
        return undefined;
    }
    return {
        count: up + starting,
        tone: `neutral`,
        ...(up > 0 ? { tooltip: t(`run.view.runningCount`, { count: up }, up) } : {}),
        ...(starting > 0 ? { running: t(`run.badge.starting`, { count: starting }, starting) } : {}),
    };
};

/** The one badge for all of it: a failure's, saying what goes beside it, else what is going. */
export const runBadgeOf = (lanes: readonly RunLane[]): ViewBadge | undefined => {
    const failed = failedBadgeOf(lanes);
    const going = goingBadgeOf(lanes);
    if (failed === undefined || going === undefined) {
        return failed ?? going;
    }
    return { ...going, ...failed, tooltip: [failed.tooltip, going.tooltip].filter((words) => words !== undefined).join(` · `) };
};
