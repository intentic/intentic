import { fixAttemptOf } from "../../ids/conversation-ids.js";
import type { ModelRoleEntry } from "../../models/model-roles.js";
import type { AgentSummary } from "../../schemas/agents.js";
import { fixStance } from "../fix-stance.js";

/* WHAT A SOURCE OF FINDINGS PUTS ITS AGENT ON WITHOUT A PRESS (2026-12-21), decided once for every backend that has a fix
   press: Issues & PRs, Product health, and Pipelines, for a failing branch and for main's own repair. Until then a finding
   nobody was on waited in the Inbox for a person to press Fix, however plainly an agent could have started on it (four
   failed checks on bump branches and a pull request with failing checks sat at "nobody is on it" for twelve hours).

   The owner's switch is the job itself: a source starts its job unasked only while that job is on a rung of the model
   ladder (Sandbox ▸ Agent ▸ Jobs). Taken off the ladder ("Not assigned"), the job waits for a press again, which still
   opens on the presser's chat model. No second switch, so the page that says which models a job spends also says
   whether the sandbox spends them by itself.

   What it starts is bounded four ways. Once per finding: a finding any attempt was ever made at, live, ended or filed
   away, is never started again here, so a fix that failed hands the finding to the reader instead of looping. Only what
   moved lately (`freshFor`): the day the job goes on the ladder must not put an agent on every issue open for a year,
   and one of those that moves again is fresh then. A few at once: agents of this source working or waiting on an
   allowance count against `atOnce`, so a burst becomes a trickle. And a day's ceiling, so a repository whose issues
   arrive by the hundred cannot spend the owner's allowance in an afternoon. A person's press is held to none of these. */

export interface AutoFixLimits {
    // Agents of the source in flight at one time (working, or waiting on an allowance), pressed or started here.
    readonly atOnce: number;
    // Starts without a press in any 24 hours.
    readonly perDay: number;
    // How lately a finding must have appeared or moved (ms) to be started on.
    readonly freshFor: number;
}

const DAY_MS = 24 * 60 * 60_000;

export const AUTO_FIX_LIMITS: AutoFixLimits = { atOnce: 3, perDay: 12, freshFor: 3 * DAY_MS };

/** What `GET /settings/model-roles` says of one job that this rule reads: whose it is, whether it is served, and the rung
 *  it is on now. */
export type JobPlacement = Pick<ModelRoleEntry, "id" | "enabled" | "on">;

/** Whether a job is on a rung of the model ladder now, as the daemon serves it (`GET /settings/model-roles`). A job
 *  nobody serves, one whose extension is switched off, and one on no rung all answer false. */
export const jobOnLadder = (roles: readonly JobPlacement[], job: string): boolean =>
    roles.some((role) => role.id === job && role.enabled && role.on !== undefined);

export interface AutoFixCandidate<T> {
    // The finding's derived conversation id, which its first attempt wears.
    readonly base: string;
    // When it appeared or last moved (ms): the newest starts first, so a fresh breakage never waits behind a backlog.
    readonly since: number;
    readonly of: T;
}

export interface AutoFixRoom {
    // The live roster.
    readonly roster: readonly AgentSummary[];
    // Every conversation id the sandbox knows besides the roster's: the archive's.
    readonly archivedIds: Iterable<string>;
    // Whether a conversation is one of this source's fix agents, by its id family.
    readonly mine: (conversationId: string) => boolean;
    // When this source started agents without a press (ms); older than a day is ignored.
    readonly started: readonly number[];
    readonly now: number;
}

/** How many more agents the source may start without a press right now. */
export const autoFixRoom = (room: AutoFixRoom, limits: AutoFixLimits = AUTO_FIX_LIMITS): number => {
    const inFlight = room.roster.filter((agent) => {
        if (!room.mine(agent.id)) {
            return false;
        }
        const stance = fixStance(agent).kind;
        return stance === "working" || stance === "waiting";
    }).length;
    const today = room.started.filter((at) => at > room.now - DAY_MS).length;
    return Math.max(0, Math.min(limits.atOnce - inFlight, limits.perDay - today));
};

/** The candidates to start now: those that moved lately and no attempt was ever made at, newest first, as many as
 *  there is room for. */
export const autoFixPicks = <T>(candidates: readonly AutoFixCandidate<T>[], room: AutoFixRoom, limits: AutoFixLimits = AUTO_FIX_LIMITS): T[] => {
    const known = [...room.roster.map((agent) => agent.id), ...room.archivedIds];
    const untried = candidates.filter(
        (candidate) => candidate.since > room.now - limits.freshFor && !known.some((id) => fixAttemptOf(candidate.base, id) !== undefined),
    );
    return untried
        .toSorted((left, right) => right.since - left.since)
        .slice(0, autoFixRoom(room, limits))
        .map((candidate) => candidate.of);
};
