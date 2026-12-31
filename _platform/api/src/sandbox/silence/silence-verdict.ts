import { type ActiveHost, ActiveHostSchema, type HostReport } from "@intentic/api-contract";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../durations.js";
import { goingExplains, type Going } from "./going.js";

/* WHETHER A SILENT SANDBOX IS NEWS TO ITS OWNER (2026-12-31), judged from what the platform knows and nothing else. Pure.
 *
 * A message that cries wolf is switched off within a week and then says nothing on the day it matters, so everything
 * here errs towards silence. The hard case is a computer that is gone too: a dead one and one whose owner closed the lid
 * look the same from here. Two things tell them apart. What goes away on purpose usually says so first (going.ts). And a
 * computer that is left on has a record: watched for a week without being away unannounced. One without that record is
 * taken for one that is switched off now and then, and its owner is told only when the computer itself answers and the
 * sandbox on it does not. */

// How long a sandbox may be out of reach before it is news, by how often its owner was told of it in the last day: a
// connection that comes and goes is one message, then hardly any.
const PATIENCE_MS = [5 * MINUTE_MS, 30 * MINUTE_MS, 2 * HOUR_MS] as const;
// A computer that is gone too gets longer: a restart for its system's updates looks like this.
const GONE_PATIENCE_MS = 10 * MINUTE_MS;
// Its computer is mending it, by its own fresh word: worth waiting for, up to a point.
const MENDING_PATIENCE_MS = 15 * MINUTE_MS;
const MENDING_FRESH_MS = 5 * MINUTE_MS;
// What said it was restarting or updating comes back by itself; the longest is an update that builds an image first.
const RETURNING_PATIENCE_MS = 30 * MINUTE_MS;

// The record that says a computer is left on.
const WATCHED_FOR_MS = 7 * DAY_MS;
export const RECORD_MS = 21 * DAY_MS;
// Shorter than this is a restart or a bad connection, and says nothing about whether the computer is switched off at times.
export const ABSENCE_MS = 10 * MINUTE_MS;

// What is known of the computer. `ours` is a machine intentic runs, which is known to run.
export type SilentComputer = `gone` | `answers` | `ours`;

export type Quiet =
    // An outage of the edge or the platform: everybody's tunnels went.
    | `ours`
    // Its owner does not want to hear.
    | `unwanted`
    | `asleep`
    // Somebody stopped it, or switched its computer off or put it to sleep.
    | `on-purpose`
    // It said it was restarting or updating, a moment ago.
    | `returning`
    // Not for long enough yet.
    | `waiting`
    // Its computer is gone too, and is not one that is always on.
    | `may-be-off`;

export type SilenceVerdict =
    | { readonly tell: false; readonly why: Quiet }
    // `was` is what it said it was doing when it went and never came back from.
    | { readonly tell: true; readonly computer: SilentComputer; readonly was?: `restart` | `update` };

// One earlier stretch of silence of a sandbox on the computer it runs on now.
export interface Absence {
    readonly since: Date;
    readonly backAt: Date | null;
    readonly toldAt: Date | null;
}

export interface SilenceFacts {
    readonly since: Date;
    readonly clockFrom: Date;
    readonly ours: boolean;
    readonly wanted: boolean;
    readonly asleep: boolean;
    readonly hosted: boolean;
    readonly going: Going | null;
    // When its computer last spoke since then, by whatever means, and what `ic` there last said of the sandbox.
    readonly answeredAt: Date | null;
    readonly report: HostReport | null;
    // Since when this sandbox has been watched on this computer, and its earlier silences there.
    readonly watchedSince: Date;
    readonly absences: readonly Absence[];
}

const lasted = (absence: Absence): number => (absence.backAt?.getTime() ?? absence.since.getTime()) - absence.since.getTime();

/** Whether its record says the computer is one that is left on. A stretch its owner was told of counts for less than one
 * nobody was: it was taken for a failure then, and one failure must not silence the next. */
export const isLeftOn = (facts: Pick<SilenceFacts, `watchedSince` | `absences`>, now: Date): boolean => {
    if (now.getTime() - facts.watchedSince.getTime() < WATCHED_FOR_MS) {
        return false;
    }
    const recent = facts.absences.filter(
        (absence) => absence.backAt !== null && now.getTime() - absence.backAt.getTime() < RECORD_MS && lasted(absence) >= ABSENCE_MS,
    );
    const told = recent.filter((absence) => absence.toldAt !== null).length;
    return recent.length === told && told <= 1;
};

const patienceOf = (absences: readonly Absence[], now: Date): number => {
    const tells = absences.filter((absence) => absence.toldAt !== null && now.getTime() - absence.toldAt.getTime() < DAY_MS).length;
    return PATIENCE_MS[Math.min(tells, PATIENCE_MS.length - 1)] ?? PATIENCE_MS[0];
};

export const silenceVerdict = (facts: SilenceFacts, now: Date): SilenceVerdict => {
    if (facts.ours) {
        return { tell: false, why: `ours` };
    }
    if (!facts.wanted) {
        return { tell: false, why: `unwanted` };
    }
    if (facts.asleep) {
        return { tell: false, why: `asleep` };
    }
    const why = facts.going !== null && goingExplains(facts.going, facts.since) ? facts.going.why : undefined;
    const returning = why === `restart` || why === `update` ? why : undefined;
    if (why !== undefined && returning === undefined) {
        return { tell: false, why: `on-purpose` };
    }
    if (returning !== undefined && facts.going !== null && now.getTime() - facts.going.at.getTime() < RETURNING_PATIENCE_MS) {
        return { tell: false, why: `returning` };
    }
    const waited = now.getTime() - facts.clockFrom.getTime();
    const patience = patienceOf(facts.absences, now);
    if (waited < patience) {
        return { tell: false, why: `waiting` };
    }
    const was = returning === undefined ? {} : { was: returning };
    if (facts.hosted) {
        return { tell: true, computer: `ours`, ...was };
    }
    if (facts.answeredAt !== null) {
        const mending =
            facts.report !== null && facts.report.stage !== `done` && now.getTime() - Date.parse(facts.report.at) < MENDING_FRESH_MS;
        return mending && waited < MENDING_PATIENCE_MS ? { tell: false, why: `waiting` } : { tell: true, computer: `answers`, ...was };
    }
    // One that said it was restarting was running, and its computer with it, whatever that computer's record.
    if (returning === undefined && !isLeftOn(facts, now)) {
        return { tell: false, why: `may-be-off` };
    }
    return waited < GONE_PATIENCE_MS ? { tell: false, why: `waiting` } : { tell: true, computer: `gone`, ...was };
};

/* AN OUTAGE OF OURS. Tunnels end on an edge, so an edge that restarts, a network in front of it that breaks or an api that
 * was down takes many people's sandboxes at once, and none of them has anything to do. People's computers fail one owner
 * at a time: two owners' in the same few minutes is already unlikely, and a third of everybody's, or ten people's, is
 * never a coincidence. Counted by owner, since one person's sandboxes share a computer. */
const MANY_OWNERS = 10;

export const isOurOutage = (ownersLost: number, ownersHeld: number): boolean =>
    ownersLost >= 2 && (ownersLost >= MANY_OWNERS || ownersLost * 3 >= ownersHeld);

// The outage is over once half of what it took is back; what is still missing then gets its own time from there. One that
// lasts this long is no longer told apart from the sandboxes that would have gone by themselves.
const OUTAGE_MOST_MS = 2 * HOUR_MS;
export const outageIsOver = (taken: number, missing: number, outageAt: Date, now: Date): boolean =>
    missing * 2 <= taken || now.getTime() - outageAt.getTime() > OUTAGE_MOST_MS;

/** The computer a row says runs it, when it says one. */
export const hostOf = (stored: unknown): ActiveHost | undefined => {
    const parsed = ActiveHostSchema.safeParse(stored);
    return parsed.success ? parsed.data : undefined;
};
// Windows spells its name in capitals and WSL beside it does not.
export const hostKey = (host: string): string => host.trim().toLowerCase();
