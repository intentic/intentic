import { fixAttemptOf } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { fixStance } from "@intentic/sandbox-contract/state/fix-stance";

/* WHICH PROBLEMS GET AN AGENT WITHOUT A PRESS (2026-12-21), decided once for every source of them: Issues & PRs, Product
   health, and the Pipelines board on a branch that is not main's. Until then a finding nobody was on waited in the Inbox
   for a person to press Fix, however plainly an agent could have started on it (four failed checks on bump branches and a
   pull request with failing checks sat at "nobody is on it" for twelve hours).

   The owner's switch is the job itself: a source's job starts unasked only while it is on a rung of the model ladder
   (Sandbox ▸ Agent ▸ Jobs; the contract's `jobOnLadder`). Taken off the ladder ("Not assigned"), the job waits for a press again, which still opens on
   the presser's chat model. No second switch, so the page that says which models a job spends also says whether the
   sandbox spends them by itself.

   What it starts is bounded four ways. Once per problem: one any attempt was ever made at, live, ended or filed away, is
   never started again here, so a fix that failed hands the problem to the reader instead of looping. Only what moved
   lately (`freshFor`): the day the job goes on the ladder must not put an agent on every issue open for a year, and one
   of those that moves again is fresh then. A few at once: agents working on a problem or waiting on an allowance count
   against `atOnce`, so a burst becomes a trickle. And a day's ceiling, so a repository whose issues arrive by the hundred
   cannot spend the owner's allowance in an afternoon. The last two are the sandbox's, over every source together: until
   the rule moved here each source counted for itself, so three of them came to nine at once and 36 a day. A person's
   press is held to none of these. */

const DAY_MS = 24 * 60 * 60_000;

const UNASKED_LIMITS = {
    // Agents on a problem in flight at one time (working, or waiting on an allowance), pressed or started here.
    atOnce: 3,
    // Starts without a press in any 24 hours.
    perDay: 12,
    // How lately a problem must have appeared or moved (ms) to be started on.
    freshFor: 3 * DAY_MS,
} as const;

/** How many more agents may start without a press: beside the ones in flight, and before the day's ceiling. */
export interface UnaskedRoom {
    readonly atOnce: number;
    readonly today: number;
}

/** The room there is now, given every live agent on a problem and when each unasked start was made (ms; older than a day
 *  is ignored). */
export const unaskedRoom = (onProblems: readonly AgentSummary[], started: readonly number[], now: number): UnaskedRoom => {
    const inFlight = onProblems.filter((agent) => ["working", "waiting"].includes(fixStance(agent).kind)).length;
    const today = started.filter((at) => at > now - DAY_MS).length;
    return { atOnce: Math.max(0, UNASKED_LIMITS.atOnce - inFlight), today: Math.max(0, UNASKED_LIMITS.perDay - today) };
};

/** The problems an agent may start on without a press, newest first, so a fresh breakage never waits behind a backlog:
 *  those that moved lately and no attempt was ever made at. `known` is every conversation id there is, the archive's
 *  included. */
export const startable = <T extends { readonly id: string; readonly since: number }>(owed: readonly T[], known: readonly string[], now: number): T[] =>
    owed
        .filter((problem) => problem.since > now - UNASKED_LIMITS.freshFor && !known.some((id) => fixAttemptOf(problem.id, id) !== undefined))
        .toSorted((left, right) => right.since - left.since);
