import type { AgentChanges, AgentHistory } from "@intentic/sandbox-contract/schemas/git/git";
import { defaultGit } from "@intentic/base/git";
import { branchSha } from "../../../git/agent-refs.js";
import { feedHeadSha } from "../../../git/changes/changes.js";
import { generationMemo } from "../../../git/feed/generation-memo.js";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import { intoOf, landTargetOf } from "../land-target.js";
import { historyOf, type PassReader, type ReviewDeps, type ReviewPass, reviewOf } from "./review.js";

const PASS_AGE_MS = 10_000;
const PASSES_KEPT = 32;

// What a pass is read from: the checkouts whose every change moves it, and all else that does, the commits it compares
// among it. A copy put away is no checkout and counts no changes, so naming one kept no finished conversation's pass.
const inputsOf = async (deps: ReviewDeps, entry: IsolatedAgent): Promise<{ readonly dirs: string[]; readonly metadata: string }> => {
    const { agentWorktrees } = deps;
    const into = intoOf(await landTargetOf(deps, entry));
    const repos = await Promise.all(
        entry.placement.repos.map(async ({ repo }) => {
            const main = agentWorktrees.mainDir(repo);
            const [attached, head, tip] = await Promise.all([
                agentWorktrees.attached(entry.id, repo),
                // a commit that cannot be read is the pass's to report, which skips that repo.
                feedHeadSha(main).catch(() => undefined),
                branchSha(main, entry.placement.branch, defaultGit).catch(() => undefined),
            ]);
            return {
                dirs: [...(attached ? [agentWorktrees.worktreeDir(entry.id, repo)] : []), main, ...(into === undefined ? [] : [agentWorktrees.worktreeDir(into, repo)])],
                stands: [attached, head, tip, agentWorktrees.repoBusy(repo)],
            };
        }),
    );
    return { dirs: repos.flatMap(({ dirs }) => dirs), metadata: JSON.stringify([entry.placement, entry.landing, into, repos.map(({ stands }) => stands)]) };
};

export interface ReviewReader {
    readonly review: (entry: IsolatedAgent) => Promise<AgentChanges>;
    readonly history: (entry: IsolatedAgent) => Promise<AgentHistory>;
}

// The checkout feed excludes ignored directories and holes in the composition. Always refresh those peripherals;
// cache only the expensive Git pass. Authorization stays in the route, before this reader is reached.
export const createReviewReader = (deps: ReviewDeps): ReviewReader => {
    const memo = generationMemo<ReviewPass>({ maxAgeMs: PASS_AGE_MS, maxEntries: PASSES_KEPT });
    // Each conversation's last pass, under way or done, for the history asked right behind its review. The memo keeps
    // nothing of a checkout the feed has only begun to count, which is every one nobody read lately. Committed rows are
    // decided by the commits `metadata` names, so the history takes the pass on those; a review never does.
    const last = new Map<string, { readonly metadata: string; readonly at: number; readonly pass: Promise<ReviewPass> }>();
    const passOf =
        (entry: IsolatedAgent, onCommits: boolean): PassReader =>
        async (read) => {
            const { dirs, metadata } = await inputsOf(deps, entry);
            const held = last.get(entry.id);
            if (onCommits && held?.metadata === metadata && Date.now() - held.at < PASS_AGE_MS) {
                return held.pass;
            }
            const taken = { metadata, at: Date.now(), pass: memo(entry.id, dirs, metadata, read) };
            last.delete(entry.id);
            last.set(entry.id, taken);
            const [oldest] = last.keys();
            if (last.size > PASSES_KEPT && oldest !== undefined) {
                last.delete(oldest);
            }
            try {
                return await taken.pass;
            } catch (error) {
                if (last.get(entry.id) === taken) {
                    last.delete(entry.id);
                }
                throw error;
            }
        };
    return {
        review: (entry) => reviewOf(deps, entry, passOf(entry, false)),
        history: (entry) => historyOf(deps, entry, passOf(entry, true)),
    };
};
