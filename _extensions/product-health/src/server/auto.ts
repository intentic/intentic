import { errorMessage } from "@intentic/base/errors";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { type AutoFixCandidate, autoFixPicks, jobOnLadder, type JobPlacement } from "@intentic/sandbox-contract/state/fixes/auto-fix";
import { owedOf } from "../owed.js";
import type { Finding } from "../wire.js";
import { type FixOutcome, PRODUCT_HEALTH_FIX } from "./fix.js";
import { fixBase } from "./snapshot.js";

/* AN AGENT ON A FINDING WITHOUT A PRESS (2026-12-21). Until then an error, a firing alert or a failed health check sat in
   the Inbox at "nobody is on it" until somebody pressed Fix with agent, though the press was all it asked for. After
   each round the backend now presses it itself, as the extension, for the findings a fix is owed on and no agent was
   ever on, by the rule every source of findings shares (the contract's state/fixes/auto-fix.ts): only while this extension's
   job is on a rung of the model ladder (Sandbox ▸ Agent ▸ Jobs), once per finding, what PostHog saw in the last three
   days, a few at a time and a day's ceiling.

   Never an Inbox report: starting on one claims it in PostHog, and nothing writes to PostHog by itself. A report keeps
   its press, and an automation on this extension's listener can still take it. The turn is the press's own: an isolated
   worktree, the fenced brief, marked as carrying outside words, its fix waiting on its branch for review. */

/** Whether a finding is one the backend presses Fix for: a fix nobody is on is owed (owed.ts, so nothing snoozed, no
 *  owner's step, no decision or advice), the press is on offer, and it is not an Inbox report. */
export const startsUnasked = (finding: Finding, now: number): boolean =>
    finding.source !== `report` && finding.actions.includes(`fix`) && owedOf(finding, now) === `unowned`;

// When PostHog last saw it: an error still happening is fresh however long ago it first appeared.
const candidateOf = (finding: Finding): AutoFixCandidate<Finding> => ({ base: fixBase(finding.id), since: finding.lastSeen ?? finding.since ?? 0, of: finding });

// Whether a conversation is one of this extension's own attempts, by the family `fixBase` mints.
const mine = (conversationId: string): boolean => conversationId.startsWith(`health-`);

export interface AutoDeps {
    // The jobs as the daemon serves them now, each with the setup it is on.
    readonly jobs: () => Promise<readonly JobPlacement[]>;
    // The board's findings, joined with the agent on each.
    readonly findings: () => Promise<readonly Finding[]>;
    readonly roster: () => Promise<readonly AgentSummary[]>;
    readonly archivedIds: () => Promise<readonly string[]>;
    // The press itself, with nobody pressing.
    readonly fix: (finding: Finding) => Promise<FixOutcome>;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

export interface AutoFixer {
    // One pass over the board, leaving out the findings named (what the round just handed the listener); answers the
    // findings an agent was started on.
    readonly pass: (leave?: ReadonlySet<string>) => Promise<readonly Finding[]>;
}

export const createAutoFixer = (deps: AutoDeps): AutoFixer => {
    // When this backend started an agent without a press, for the day's ceiling. In memory: a restart forgets the count,
    // never the findings, since a finding an attempt exists for is not started again.
    const started: number[] = [];
    return {
        pass: async (leave = new Set()) => {
            if (!jobOnLadder(await deps.jobs(), PRODUCT_HEALTH_FIX)) {
                return [];
            }
            const now = deps.now();
            const candidates = (await deps.findings()).filter((finding) => !leave.has(finding.id) && startsUnasked(finding, now)).map(candidateOf);
            if (candidates.length === 0) {
                return [];
            }
            const picks = autoFixPicks(candidates, { roster: await deps.roster(), archivedIds: await deps.archivedIds(), mine, started, now });
            const begun: Finding[] = [];
            for (const finding of picks) {
                try {
                    const outcome = await deps.fix(finding);
                    if (outcome.kind === `started`) {
                        started.push(deps.now());
                        begun.push(finding);
                        deps.log(`started ${outcome.conversationId} on ${finding.id} without a press`);
                    }
                } catch (error) {
                    // The daemon refused the start (no model can serve, the sandbox is full): the finding stays the reader's.
                    deps.log(`could not start an agent on ${finding.id} without a press: ${errorMessage(error)}`);
                }
            }
            return begun;
        },
    };
};
