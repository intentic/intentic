import { sameProcess } from "@intentic/base/proc-stat";
import {
    AGENT_SESSION_PREFIX,
} from "@intentic/sandbox-contract/session-names";
import type { Logger } from "pino";
import { errnoCode } from "@intentic/base/errors";
import { forkedExec } from "@intentic/base/git";
import { WORKLOAD_ENV } from "../../seams/workload-stamp.js";
import type { TmuxRead } from "../../terminal/terminal-session.js";
import { TMUX_OWNER_OPTION, type TmuxListing, tmuxFollow, tmuxListing } from "../../terminal/tmux-watch.js";
import { type ScannedProcess, scanProcesses } from "../resources/process-scan.js";
import { endProcess, overdueDetached, processAges } from "./generation-sweep.js";
import { type Leftover, type LeftoverPolicy, leftoverProcesses, ownProcessGroup, signalFor, type SweptProcess, UNTAGGED_SHIELD_MS } from "./leftovers.js";
import { closeIdleBrowsers, type ReaperBrowsers } from "./reaping/browser-reaper.js";
import {
    type AgentSessionState,
    paneShields,
    parseSessionOwner,
    reapableAgentSessionNames,
    reapableTaggedSessionNames,
    sessionKind,
    sessionsOf,
} from "./reaping/session-policy.js";
import { bothLeft, createPassClock, NOTHING_LEFT, nextPassAt, type PassLeft, processesLeft, spacedPasses } from "./reaping/reaper-clock.js";
import { type ScratchSweepDeps, sweepScratch as sweepTmpScratch } from "./reaping/scratch-sweep.js";

// A signal sent to a process that exited meanwhile (ESRCH), or whose id now names someone else's (EPERM), lost a race
// the next pass settles; any other refusal is a fault worth surfacing.
const signalRaced = (error: unknown): boolean => {
    const code = errnoCode(error);
    return code === "ESRCH" || code === "EPERM";
};

// SIGTERM to one process: false when it was already gone (the goal), and any refusal signalRaced does not excuse thrown.
const askToEnd = (pid: number): boolean => {
    try {
        process.kill(pid, "SIGTERM");
        return true;
    } catch (error) {
        if (signalRaced(error)) {
            return false;
        }
        throw error;
    }
};

// Reclaims everything a conversation holds (processes, tmux terminals, browser records, scratch /tmp state) once the
// turn registry reports it stopped, on one clock instead of one policy per resource kind. Archive and discard bypass
// the grace and reap immediately, attached terminals included.

// How long a stopped owner's resources wait before reclaim: processes wait out their own SDK unwind and SIGTERM chain;
// terminals wait long enough for a live scrollback and a delayed follow-up message to still find their job.
const PROCESS_GRACE_MS = 2 * 60_000;
const TERMINAL_GRACE_MS = 10 * 60_000;
// How long a session whose owner is still LIVE may sit untouched before its own clock ends it. Everything below
// keys off the owner having stopped, which a conversation that goes on working never does — so the session of a
// turn it replaced an hour ago is held, and so is anything stuck inside it (measured: a hung `npx` held a queue
// slot for 26 minutes in a session its conversation had moved on from). Six times the stopped grace, because
// here the cost of being wrong is a live conversation losing scrollback it might still come back to.
const TERMINAL_IDLE_MS = 60 * 60_000;
// How long a browser nobody is driving stays open, on its own clock rather than its owner's. Matched to the terminal
// grace: both are things a turn may come back to, and a Chromium is the more expensive of the two to leave standing
// (a dozen processes and a few hundred MB against a tmux session's kilobytes).
const BROWSER_IDLE_MS = 10 * 60_000;

// How soon a pass follows one that left something on a clock of its own (reaping/reaper-clock.ts).
const SWEEP_INTERVAL_MS = 60_000;
// How far apart the passes are that tmux's changes and beginning runs ask for. A pass reads tmux and every process on the
// machine, and agents at work change tmux on every command (84 changes a minute on 2026-12-22, each a pass until then),
// while the shortest grace a pass serves is two minutes.
const CHANGE_SPACING_MS = 10_000;

// The browser records the reaper closes (browser/sessions/browser-sessions.ts), handed in since browsers sit above
// system/: the owners with a browser running, the sessions nobody has driven for `idleMs`, and closing either.
export type { ReaperBrowsers } from "./reaping/browser-reaper.js";

export interface ReaperDeps {
    readonly browsers: ReaperBrowsers;
    // Whether this owner still has a run in flight, per the turn registry (plus the reserved owners).
    readonly ownerLive: (owner: string) => boolean;
    // The same question for its processes alone: a turn in flight, not a watch the conversation waits on. A watch keeps
    // the conversation for its wake, never a finished turn's processes (2026-10-05). Absent, `ownerLive`.
    readonly processOwnerLive?: (owner: string) => boolean;
    // Whether this conversation is gone for good (deleted, or archived): true or false once the registry can say,
    // undefined while it cannot. Retires the sessions an agent made by hand. Absent, none are retired.
    readonly ownerGone?: (owner: string) => boolean | undefined;
    // Whether this owner is a conversation this daemon's registry knows (leftovers.ts LeftoverPolicy.ownerKnown).
    readonly ownerKnown: (owner: string) => boolean;
    // tmux session names of turns in flight.
    readonly liveSessionNames: () => ReadonlySet<string>;
    // Every live tmux pane's root pid, and every holder outside tmux (a dev preview): the kept listing to find leftovers
    // by, a fresh one before any is signalled (terminal-session.ts).
    readonly panePids: (read?: TmuxRead) => Promise<Map<number, string>>;
    // The processes of background jobs in jails, whose tmux servers the listing above never reaches (2026-12-29): each job's
    // runner, with the terminal it is in, and the servers those are on. Absent, no jail holds one.
    readonly jailedJobs?: () => Promise<JailedJobShields>;
    // The sessions as tmux lists them; the daemon's listing, kept between tmux's own changes, by default.
    readonly tmux?: TmuxListing;
    // Fires when tmux says a session, pane or attached client changed; the daemon's watch by default (tmux-watch.ts).
    readonly onTmuxChange?: (listener: () => void) => () => void;
    // The /tmp capture dirs of jobs kept running for the person, which the tmp sweep leaves however quiet they are.
    readonly keptJobDirs?: (root: string) => Promise<readonly string[]>;
    // The processes on this machine; procfs's (resources/process-scan.ts) by default.
    readonly scan?: () => Promise<ScannedProcess[]>;
    // Told once a forced reap (an archive, a discard) has ended what the conversation ran: what the daemon only kept open
    // for those processes to reach goes with them.
    readonly onForcedReap?: (owner: string) => void;
    // Fires with the conversation id the moment a run finishes, seeding the stop clock.
    readonly onOwnerStopped: (listener: (owner: string) => void) => () => void;
    // Fires with the conversation id as a run begins: while it runs, the passes keep a minute's clock.
    readonly onWorkBegan?: (listener: (owner: string) => void) => () => void;
    readonly logger: Logger;
    readonly browserUnderPressure?: () => Promise<boolean>;
}

export interface JailedJobShields {
    readonly panes: ReadonlyMap<number, string>;
    readonly servers: ReadonlySet<number>;
}

export interface ResourceReaper {
    readonly start: () => void;
    readonly stop: () => void;
    // One full sweep pass, exposed for boot and tests; never rejects.
    readonly sweep: () => Promise<void>;
    // Reaps everything this conversation holds immediately. `force` also kills attached terminals, for archive and
    // discard, which have already decided the conversation is over.
    readonly reapConversation: (owner: string, options?: { readonly force?: boolean }) => Promise<void>;
    // The expired /tmp scratch, on the housekeeping clock (bootstrap/boot-chores.ts); never rejects.
    readonly sweepScratch: () => Promise<void>;
    readonly metrics: () => Readonly<Record<string, number>>;
}

const killSession = async (name: string): Promise<void> => {
    await forkedExec("tmux", ["kill-session", "-t", `=${name}`]).catch(() => undefined);
};

// A hand-made session's owner, from the environment its creating shell carried in, written onto the session as the
// owner option so it outlives a later attach (which drops a variable the attaching client lacks).
const ownerFromEnvironment = async (name: string): Promise<string | undefined> => {
    const shown = await forkedExec("tmux", ["show-environment", "-t", `=${name}`, WORKLOAD_ENV]).catch(() => undefined);
    const owner = parseSessionOwner(shown?.stdout ?? "");
    if (owner !== undefined) {
        await forkedExec("tmux", ["set-option", "-t", `=${name}:`, TMUX_OWNER_OPTION, owner]).catch(() => undefined);
    }
    return owner;
};

// Hand-made sessions' owners, asked of tmux once per session rather than at every pass: none carried is remembered too,
// so a person's own session is not asked again each time, and a session gone is forgotten.
const sessionTags = () => {
    const known = new Map<string, string | undefined>();
    const tagged = async (session: AgentSessionState): Promise<AgentSessionState> => {
        if (session.owner !== undefined || sessionKind(session) === "own") {
            return session;
        }
        const key = session.key ?? session.name;
        if (!known.has(key) || session.key === undefined) {
            known.set(key, await ownerFromEnvironment(session.name));
        }
        const owner = known.get(key);
        return owner === undefined ? session : { ...session, owner };
    };
    return async (sessions: readonly AgentSessionState[]): Promise<AgentSessionState[]> => {
        const listed = new Set(sessions.map((session) => session.key ?? session.name));
        for (const key of known.keys()) {
            if (!listed.has(key)) {
                known.delete(key);
            }
        }
        return await Promise.all(sessions.map(tagged));
    };
};

// A watch check or an edit rule's command past its own deadline, whichever run started it, ended with its group; answers
// which.
const endOverdue = (scanned: readonly ScannedProcess[], now: number): number[] => {
    const leaders = new Map(scanned.map((entry) => [entry.pid, entry]));
    return overdueDetached(scanned, now).filter((pid) => endProcess(leaders.get(pid)!, "SIGKILL"));
};

// The scan with each process's age, read only when an untagged pane makes age matter.
const aged = async (scanned: readonly ScannedProcess[], needed: boolean): Promise<readonly SweptProcess[]> => {
    if (!needed) {
        return scanned;
    }
    const ages = await processAges(scanned).catch(() => new Map<number, number>());
    return scanned.map((entry) => {
        const ageMs = ages.get(entry.pid);
        return ageMs === undefined ? entry : { ...entry, ageMs };
    });
};

// Which stamped processes nobody holds by these panes, and when the soonest one an untagged pane shields only for its
// youth comes of age (leftovers.ts UNTAGGED_SHIELD_MS): no event says so.
const leftoversBy = async (
    scanned: readonly ScannedProcess[],
    panes: ReadonlyMap<number, string>,
    sessions: readonly AgentSessionState[],
    policy: Omit<LeftoverPolicy, "panePids" | "untaggedPanePids">,
    now: number,
): Promise<{ readonly leftovers: Leftover[]; readonly dueAt: number | undefined }> => {
    const shields = paneShields(panes, sessions);
    const swept = await aged(scanned, shields.untagged.size > 0);
    const leftovers = leftoverProcesses(swept, { ...policy, panePids: shields.full, untaggedPanePids: shields.untagged });
    if (shields.untagged.size === 0) {
        return { leftovers, dueAt: undefined };
    }
    const held = new Set(leftovers.map((entry) => entry.pid));
    const ages = new Map(swept.map((entry) => [entry.pid, entry.ageMs]));
    const youngOnly = leftoverProcesses(swept, { ...policy, panePids: shields.full }).filter((entry) => !held.has(entry.pid));
    const comesOfAge = youngOnly.flatMap((entry) => {
        const ageMs = ages.get(entry.pid);
        return ageMs === undefined ? [] : [now + UNTAGGED_SHIELD_MS - ageMs];
    });
    return { leftovers, dueAt: comesOfAge.length === 0 ? undefined : Math.min(...comesOfAge) };
};

// The agent sessions whose clocks are up, and the hand-made ones whose conversation is gone past the grace.
interface ReapableSessions {
    readonly agents: string[];
    readonly handMade: string[];
}

// A holder in the pane listing that is no tmux session's pane: a dev preview, whose idle stop rides the pass, or a jailed
// job, whose jail the pass ends once its conversation may reach less (composition.ts jailedJobs).
const holdsOutsideTmux = (panes: ReadonlyMap<number, string>, sessions: readonly AgentSessionState[]): boolean => {
    const names = new Set(sessions.map((session) => session.name));
    return [...panes.values()].some((name) => !names.has(name));
};

const scratchDepsOf = ({ logger, keptJobDirs }: ReaperDeps): ScratchSweepDeps => (keptJobDirs === undefined ? { logger } : { logger, keptJobDirs });

const justOne = (pid: number | undefined): ReadonlySet<number> => new Set(pid === undefined ? [] : [pid]);

// After a forced reap's SIGTERM, how long its processes have before SIGKILL, and how long the owner is remembered for
// it: the registry may forget the conversation the moment the reap returns (a discard), and the sweep would then no
// longer license a survivor outside the daemon's group.
const FORCED_KILL_AFTER_MS = 10_000;

// The processes of a conversation that is over, whatever the registry says of it by now, but for the tmux `server`.
const leftBehindBy = async (owner: string, deps: ReaperDeps, group: number, server: number | undefined): Promise<Leftover[]> => {
    const [scanned, panes] = await Promise.all([(deps.scan ?? scanProcesses)(), deps.panePids("fresh")]);
    return leftoverProcesses(scanned, {
        group,
        ownerLive: (candidate) => candidate !== owner && (deps.processOwnerLive ?? deps.ownerLive)(candidate),
        ownerKnown: (candidate) => candidate === owner || deps.ownerKnown(candidate),
        panePids: new Set(panes.keys()),
        spared: justOne(server),
        selfPid: process.pid,
    }).filter((leftover) => leftover.owner === owner);
};

export const createResourceReaper = (deps: ReaperDeps): ResourceReaper => {
    const { logger } = deps;
    const tmux = deps.tmux ?? tmuxListing;
    const tags = sessionTags();
    const group = ownProcessGroup();

    const processOwnerLive = deps.processOwnerLive ?? deps.ownerLive;
    // Owner → when first known stopped; cleared when the owner runs again, resetting its grace window.
    const stoppedAt = new Map<string, number>();
    // Owner → when first known gone for good, for the sessions its agent made by hand.
    const goneAt = new Map<string, number>();
    // Owner → until when a forced reap licenses its processes, whatever the registry says by then.
    const forcedUntil = new Map<string, number>();
    // Since when a pid has been unowned, and which pids were already asked; both pruned to pids still visible.
    const unownedSince = new Map<number, { since: number; start: number | undefined }>();
    const asked = new Set<number>();
    // Owners whose run began and has not been seen to settle: while one runs, the passes keep a minute's clock.
    const working = new Set<string>();
    let running = false;
    // A pass asked for while one ran: it runs again once that one is done, so what changed meanwhile is looked at.
    let again = false;
    let subscriptions: (() => void)[] | undefined;
    const scheduled = new Set<ReturnType<typeof setTimeout>>();
    const clock = createPassClock(() => void sweep());
    const passes = spacedPasses(clock, CHANGE_SPACING_MS, () => void sweep());

    const ownerStoppedSince = (owner: string, now: number): number | undefined => {
        if (deps.ownerLive(owner)) {
            stoppedAt.delete(owner);
            return undefined;
        }
        const since = stoppedAt.get(owner) ?? now;
        stoppedAt.set(owner, since);
        return since;
    };

    const goneSince = (owner: string, now: number): number | undefined => {
        if (deps.ownerGone?.(owner) !== true) {
            goneAt.delete(owner);
            return undefined;
        }
        const since = goneAt.get(owner) ?? now;
        goneAt.set(owner, since);
        return since;
    };

    const forced = (owner: string, now: number): boolean => (forcedUntil.get(owner) ?? 0) > now;

    // Signals the leftovers past their grace that a fresh pane listing still finds nobody holding: the kept one may miss a
    // pane tmux announced nothing for (respawn-pane, swap-pane), and the processes under it must never be exposed by it.
    const reclaim = async (due: readonly Leftover[], still: () => Promise<ReadonlySet<number>>): Promise<Leftover[]> => {
        if (due.length === 0) {
            return [];
        }
        const held = await still();
        const reclaimed: Leftover[] = [];
        for (const leftover of due) {
            if (
                !held.has(leftover.pid) ||
                leftover.startTimeTicks === undefined ||
                !sameProcess({ pid: leftover.pid, startTimeTicks: leftover.startTimeTicks })
            ) {
                unownedSince.delete(leftover.pid);
                asked.delete(leftover.pid);
                continue;
            }
            try {
                process.kill(leftover.pid, signalFor(leftover.pid, asked));
                reclaimed.push(leftover);
                asked.add(leftover.pid);
            } catch (error) {
                // Already gone, or not ours to signal; the next pass sees the truth. Anything else is not a race.
                if (!signalRaced(error)) {
                    throw error;
                }
            }
        }
        return reclaimed;
    };

    // Everything that holds a process open now: the panes tmux lists, each holder outside it, and the jailed jobs; and the
    // servers those terminals are on, `server` the one tmux's own listing named.
    const holders = async (read: TmuxRead, server: number | undefined): Promise<{ readonly panes: Map<number, string>; readonly spared: ReadonlySet<number> }> => {
        const [listed, jailed] = await Promise.all([deps.panePids(read), deps.jailedJobs?.()]);
        return { panes: new Map([...listed, ...(jailed?.panes ?? [])]), spared: new Set([...justOne(server), ...(jailed?.servers ?? [])]) };
    };

    const sweepProcesses = async (now: number, sessions: readonly AgentSessionState[], server: number | undefined): Promise<PassLeft> => {
        if (group === undefined || process.platform !== "linux") {
            return NOTHING_LEFT;
        }
        let held: Awaited<ReturnType<typeof holders>>;
        try {
            held = await holders("current", server);
        } catch (error) {
            // Unknown panes are not "no panes": every process under a live terminal would lose its exemption.
            logger.warn({ err: error }, "reaper: could not list terminal panes, skipping the process sweep this pass");
            return { held: true, dueAt: undefined };
        }
        const scanned = await (deps.scan ?? scanProcesses)();
        const ended = endOverdue(scanned, now);
        if (ended.length > 0) {
            logger.warn({ pids: ended }, "reaper: ended detached commands past their own deadline");
        }
        const policy = {
            group,
            ownerLive: (owner: string) => !forced(owner, now) && processOwnerLive(owner),
            ownerKnown: (owner: string) => forced(owner, now) || deps.ownerKnown(owner),
            selfPid: process.pid,
        };
        const { leftovers, dueAt } = await leftoversBy(scanned, held.panes, sessions, { ...policy, spared: held.spared }, now);
        const seen = new Set(leftovers.map((entry) => entry.pid));
        for (const pid of unownedSince.keys()) {
            if (!seen.has(pid)) {
                unownedSince.delete(pid);
                asked.delete(pid);
            }
        }
        for (const leftover of leftovers) {
            const previous = unownedSince.get(leftover.pid);
            if (!previous || previous.start !== leftover.startTimeTicks) {
                asked.delete(leftover.pid);
                unownedSince.set(leftover.pid, { since: now, start: leftover.startTimeTicks });
            }
        }
        const due = leftovers.filter((leftover) => now - (unownedSince.get(leftover.pid)?.since ?? now) >= PROCESS_GRACE_MS);
        const still = async (): Promise<ReadonlySet<number>> => {
            const { panes, spared } = await holders("fresh", (await tmux.fresh()).server);
            return new Set((await leftoversBy(scanned, panes, sessions, { ...policy, spared }, now)).leftovers.map((entry) => entry.pid));
        };
        const reclaimed = await reclaim(due, still);
        if (reclaimed.length > 0) {
            logger.info(
                { reclaimed: reclaimed.length, group, owners: [...new Set(reclaimed.map((entry) => entry.owner))].slice(0, 10) },
                "reaper: reclaimed processes whose conversation had stopped",
            );
        }
        return bothLeft(processesLeft(scanned, group), { held: unownedSince.size > 0 || holdsOutsideTmux(held.panes, sessions), dueAt });
    };

    // The agent sessions and the hand-made ones whose clocks are up among these.
    const reapableAmong = (sessions: readonly AgentSessionState[], now: number): ReapableSessions => ({
        agents: reapableAgentSessionNames(
            sessions.filter((session) => session.name.startsWith(AGENT_SESSION_PREFIX)),
            now,
            { ownerStoppedSince: (owner) => ownerStoppedSince(owner, now), liveNames: deps.liveSessionNames(), graceMs: TERMINAL_GRACE_MS, idleMs: TERMINAL_IDLE_MS },
        ),
        handMade: reapableTaggedSessionNames(sessions, now, { goneSince: (owner) => goneSince(owner, now), graceMs: TERMINAL_GRACE_MS }),
    });

    const sweepTerminals = async (now: number, sessions: readonly AgentSessionState[]): Promise<void> => {
        if (sessions.length === 0) {
            return;
        }
        const kept = reapableAmong(sessions, now);
        if (kept.agents.length + kept.handMade.length === 0) {
            return;
        }
        // Found on the kept listing, whose activity stamps can only be older than tmux's: confirmed on a fresh one.
        const { agents, handMade } = reapableAmong(await tags(sessionsOf((await tmux.fresh()).panes, now)), now);
        if (agents.length > 0) {
            await Promise.all(agents.map(killSession));
            logger.info({ count: agents.length, sessions: agents.slice(0, 10) }, "reaper: killed terminals of stopped conversations");
        }
        if (handMade.length > 0) {
            await Promise.all(handMade.map(killSession));
            logger.info({ count: handMade.length, sessions: handMade.slice(0, 10) }, "reaper: killed sessions agents made whose conversation is gone");
        }
    };

    // Closes browser records of owners that have stopped; Chromium itself is reaped by the process sweep. Puts every
    // running record's owner on the stop clock, so browsing alone still closes on schedule.
    //
    // Then the same question asked of the SESSION rather than the owner: the pass above can only fire once a
    // conversation has no run in flight, so a conversation that keeps working holds every browser it ever opened —
    // measured at 25 Chromium processes for 2 browsers, one of them untouched for 21 minutes. Re-opening is what the
    // PreToolUse hook already does on the next browser call, so a closed idle session costs a relaunch, not an error.
    const sweepBrowsers = async (now: number): Promise<void> => {
        const owners = new Set<string>();
        for (const owner of deps.browsers.runningOwners()) {
            const since = ownerStoppedSince(owner, now);
            if (since !== undefined && now - since >= PROCESS_GRACE_MS) {
                owners.add(owner);
            }
        }
        await Promise.all([...owners].map((owner) => deps.browsers.closeFor(owner, true)));
        await closeIdleBrowsers(deps.browsers, now, BROWSER_IDLE_MS, deps.browserUnderPressure, logger);
    };

    // What keeps the minute's clock beside the processes' (reaping/reaper-clock.ts): work in flight, an agent's session,
    // a browser, a forced reap's survivors.
    const holding = (sessions: readonly AgentSessionState[]): boolean => {
        for (const owner of working) {
            if (!processOwnerLive(owner)) {
                working.delete(owner);
            }
        }
        return (
            working.size > 0 ||
            deps.liveSessionNames().size > 0 ||
            sessions.some((session) => session.name.startsWith(AGENT_SESSION_PREFIX) || sessionKind(session) === "tagged") ||
            deps.browsers.runningOwners().length > 0 ||
            forcedUntil.size > 0
        );
    };

    const pass = async (): Promise<PassLeft> => {
        const now = Date.now();
        // Drops stale owners so the map cannot grow forever; pruned by a day, not a grace.
        for (const [owner, since] of stoppedAt) {
            if (now - since > 24 * 3_600_000) {
                stoppedAt.delete(owner);
            }
        }
        for (const [owner, until] of forcedUntil) {
            if (until <= now) {
                forcedUntil.delete(owner);
            }
        }
        // The kept listing finds candidates; whatever is killed or signalled is confirmed on a fresh one first.
        const listed = await tmux.current();
        const sessions = await tags(sessionsOf(listed.panes, now));
        const processes = await sweepProcesses(now, sessions, listed.server);
        await sweepTerminals(now, sessions);
        await sweepBrowsers(now);
        return bothLeft(processes, { held: holding(sessions), dueAt: undefined });
    };

    const sweep = async (): Promise<void> => {
        if (running) {
            again = true;
            return;
        }
        running = true;
        let left: PassLeft = NOTHING_LEFT;
        try {
            do {
                again = false;
                passes.began();
                left = await pass();
            } while (again);
        } catch (error) {
            logger.warn({ err: error }, "reaper: sweep failed");
            // A pass that could not finish looks again in a minute, as every pass used to.
            left = { held: true, dueAt: undefined };
        } finally {
            running = false;
            passes.ended();
        }
        if (subscriptions !== undefined) {
            clock.set(passes.nextAt(nextPassAt(left, Date.now(), SWEEP_INTERVAL_MS)));
        }
    };

    // One pass `delay` from now, on its own timer: a grace edge, or a forced reap's SIGKILL.
    const passAfter = (delay: number): void => {
        const edge = setTimeout(() => {
            scheduled.delete(edge);
            void sweep();
        }, delay);
        edge.unref();
        scheduled.add(edge);
    };

    const reapConversation = async (owner: string, options: { readonly force?: boolean } = {}): Promise<void> => {
        const now = Date.now();
        try {
            const listed = await tmux.fresh();
            const sessions = sessionsOf(listed.panes, now).filter((session) => session.name.startsWith(AGENT_SESSION_PREFIX));
            const mine = sessions.filter((session) => session.owner === owner && (options.force === true || !session.attached));
            await Promise.all(mine.map((session) => killSession(session.name)));
            await deps.browsers.closeFor(owner);
            if (group !== undefined && process.platform === "linux") {
                // The conversation is over: SIGTERM its processes now; survivors meet SIGKILL on a pass after.
                // A pane listing that fails rejects to the catch below rather than exempting nothing.
                const mineToo = await leftBehindBy(owner, deps, group, listed.server);
                for (const leftover of mineToo) {
                    if (
                        leftover.startTimeTicks !== undefined &&
                        sameProcess({ pid: leftover.pid, startTimeTicks: leftover.startTimeTicks }) &&
                        askToEnd(leftover.pid)
                    ) {
                        asked.add(leftover.pid);
                        // Already past its grace: the next pass that still finds it sends the SIGKILL.
                        unownedSince.set(leftover.pid, { since: now - PROCESS_GRACE_MS, start: leftover.startTimeTicks });
                    }
                }
                if (mineToo.length > 0) {
                    // Remembered past the registry: a discard forgets the conversation the moment this returns, and the
                    // pass below must still find its survivors to SIGKILL them.
                    forcedUntil.set(owner, now + FORCED_KILL_AFTER_MS + PROCESS_GRACE_MS);
                    passAfter(FORCED_KILL_AFTER_MS);
                }
            }
            if (mine.length > 0) {
                logger.info({ owner, terminals: mine.length }, "reaper: reaped a conversation's resources on demand");
            }
        } catch (error) {
            logger.warn({ err: error, owner }, "reaper: on-demand reap failed");
        }
        if (options.force === true) {
            deps.onForcedReap?.(owner);
        }
    };

    const start = (): void => {
        if (subscriptions !== undefined) {
            return;
        }
        subscriptions = [
            deps.onOwnerStopped((owner) => {
                stoppedAt.set(owner, Date.now());
                working.delete(owner);
                // Acts grace after the stop, not after a timer notices it, via one scheduled pass per grace edge.
                passAfter(PROCESS_GRACE_MS + 2_000);
                passAfter(TERMINAL_GRACE_MS + 2_000);
            }),
            deps.onWorkBegan?.((owner) => {
                working.add(owner);
                passes.changed();
            }) ?? ((): void => undefined),
            // A session, pane or client changed: what the passes keep a clock for may have begun, or ended.
            (deps.onTmuxChange ?? tmuxFollow.onChange)(passes.changed),
        ];
    };

    const stop = (): void => {
        for (const unsubscribe of subscriptions ?? []) {
            unsubscribe();
        }
        subscriptions = undefined;
        clock.stop();
        for (const edge of scheduled) {
            clearTimeout(edge);
        }
        scheduled.clear();
    };

    return {
        start,
        stop,
        sweep,
        reapConversation,
        sweepScratch: () => sweepTmpScratch(scratchDepsOf(deps)),
        metrics: () => ({
            stoppedOwners: stoppedAt.size,
            goneOwners: goneAt.size,
            forcedOwners: forcedUntil.size,
            trackedPids: unownedSince.size,
            askedPids: asked.size,
            edgeTimers: scheduled.size,
            workingOwners: working.size,
        }),
    };
};
