import type { AgentSummary, LandConflict } from "@intentic/sandbox-contract/schemas/agents";
import { type Track, track } from "../../app/analytics";
import { COUNTED_LAND_FAILURES_KEY } from "../../app/storage/browserStorage";
import { type CountedFailures, countedFailures } from "./countedFailures";

type FailureAgent = Pick<AgentSummary, `id` | `landFailure` | `status` | `attention` | `conflictCauses` | `diff`>;
interface FailureProperties {
    readonly code: string;
    refused_count?: number;
    delta_files?: number;
}

// Observe server summaries, not component renders: the same agent can have several cards and a review open at once.
// Only categories and counts leave the editor; git's message and the refused paths can contain workspace content.
export const createLandFailureObserver = (capture: Track, seen: CountedFailures = countedFailures()) => {
    return (agent: FailureAgent, sandbox: string | undefined, conflicts?: readonly LandConflict[]): void => {
        const key = JSON.stringify([sandbox, agent.id]);
        const failure = agent.landFailure;
        const conflict = agent.attention.conflict || agent.status === `conflict`;
        const signature = failure !== undefined ? `failure:${failure.at}` : conflict ? `conflict` : undefined;
        if (signature === undefined) {
            seen.over(key);
            return;
        }
        if (!seen.first(key, signature)) { return; }
        const code = failure === undefined
            ? agent.conflictCauses?.length === 1 ? agent.conflictCauses[0] ?? `conflict` : `conflict`
            : failure.code ?? `git_failed`;
        const properties: FailureProperties = { code };
        if (conflict && conflicts !== undefined) {
            properties.refused_count = conflicts.reduce((count, repo) => count + repo.paths.length, 0);
        }
        if (agent.diff !== undefined) {
            properties.delta_files = agent.diff.files;
        }
        capture(`land_failed`, properties);
    };
};

export const observeLandFailure = createLandFailureObserver(track, countedFailures(COUNTED_LAND_FAILURES_KEY));
