import { type AgentSummary, isLongLived } from "@intentic/sandbox-contract/schemas/agents";
import { type AgentArchiveDeps, type RunningJobs, sweepable, sweepQuietCheckouts } from "../archive.js";

// HOW MANY CHECKOUTS STAND AT ONCE (2026-12-22). A checkout waits for its conversation's archive or its held work's
// reclaim, days either way, and nothing bounded how many wait together: this repository's own sandbox stood at 106, 43 GB
// of files main already has. Past CHECKOUT_CAP the ones idle longest give theirs back early, by the reclaim's own rules:
// the work is committed onto its branch first, the card stays where it was, and its next turn brings the checkout back.
// Only one settled for CAP_QUIET_MS, whose build output is gone by then too (BUILD_OUTPUT_QUIET_MS), so a day of more
// conversations than the cap keeps them all; and CAP_PER_PASS an hour, since each one is thousands of files removed.
const CHECKOUT_CAP = 25;
export const CAP_QUIET_MS = 6 * 60 * 60 * 1000;
const CAP_PER_PASS = 10;

// A long-lived conversation, which its person keeps coming back to, is never given up for room (archivableByAge).
const overCapDue = (agent: AgentSummary, now: number): boolean => !isLongLived(agent) && sweepable(agent) && now - agent.updatedAt >= CAP_QUIET_MS;

export const sweepCheckoutsOverCap = async (deps: AgentArchiveDeps, now: number, runningJobs: RunningJobs, cap: number = CHECKOUT_CAP): Promise<string[]> => {
    let standing = 0;
    if (Object.hasOwn(deps.agentWorktrees, "onDisk")) {
        // Single directory listing instead of calling presence(id) (which falls through to `git branchSha`) for every
        // retired conversation on the board.
        const onDisk = await deps.agentWorktrees.onDisk();
        for (const { id } of deps.agents.list()) {
            if (onDisk.has(id)) {
                standing += 1;
            }
        }
    } else {
        for (const { id } of deps.agents.list()) {
            standing += (await deps.agentWorktrees.presence(id)) === "present" ? 1 : 0;
        }
    }
    if (standing <= cap) {
        return [];
    }
    const reclaimed = await sweepQuietCheckouts(
        deps,
        { due: (agent) => overCapDue(agent, now), order: (left, right) => left.updatedAt - right.updatedAt, atMost: Math.min(standing - cap, CAP_PER_PASS) },
        runningJobs,
    );
    if (reclaimed.length > 0) {
        deps.logger.info({ reclaimed: reclaimed.length, standing: standing - reclaimed.length, cap }, "agents: more checkouts stood than the cap; the longest idle gave theirs back");
    }
    return reclaimed;
};

// A runner's checkout of a conversation its parent dispatched to it, quiet that long and settled, waiting on nothing
// (runners/reclaim/runner-reclaim.ts). Any settled status: a runner never lands, so its cards stay `ready` for good, and
// what decides is whether the parent already has the work, which the rule's `confirm` asks.
export const runnerCheckoutByAge = (agent: AgentSummary, now: number, quietMs: number): boolean =>
    quietMs > 0 && sweepable(agent) && now - agent.updatedAt >= quietMs;
