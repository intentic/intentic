import {
    AGENT_SESSION_PREFIX,
    BROWSER_SESSION_PREFIX,
    JOB_SESSION_PREFIX,
    PANEL_SESSION_PREFIX,
    WEB_SESSION_PREFIX,
} from "@intentic/sandbox-contract/session-names";
import { WORKLOAD_ENV } from "../../../seams/workload-stamp.js";
import { SERVICE_SESSION_PREFIX } from "../../../terminal/terminal-session.js";
import type { TmuxPane } from "../../../terminal/tmux-watch.js";
import { HOLDER_SESSION } from "../../../terminal/tmux-server.js";

// The terminal half of the reaper's policy (system/boot/reaper.ts): what it makes of what tmux lists, and which sessions
// go, decided purely from that and the owners' clocks.

// One tmux session as the sweep sees it: owner, whether attached, last activity.
export interface AgentSessionState {
    readonly name: string;
    readonly owner: string | undefined;
    readonly attached: boolean;
    readonly activityAt: number;
    // Tells two sessions of one name apart (terminal/tmux-watch.ts), for what is remembered of each.
    readonly key?: string;
}

// Parses one tab-separated row per session (name, owner, attached, activity: the owner may be empty, which a space split
// would shift every field after), not per pane; pane liveness does not matter here. An unparseable activity stamp reads as
// "just now", the safe direction since it gates a kill.
export const parseSessions = (stdout: string, now: number): AgentSessionState[] => {
    const sessions: AgentSessionState[] = [];
    for (const line of stdout.split("\n")) {
        const [name, owner, attached, activity] = line.split("\t");
        if (name === undefined || name === "" || attached === undefined) {
            continue;
        }
        const activitySeconds = Number(activity);
        sessions.push({
            name,
            owner: owner === undefined || owner === "" ? undefined : owner,
            attached: attached !== "0",
            activityAt: Number.isFinite(activitySeconds) && activitySeconds > 0 ? activitySeconds * 1000 : now,
        });
    }
    return sessions;
};

export const parseAgentSessions = (stdout: string, now: number): AgentSessionState[] =>
    parseSessions(stdout, now).filter((session) => session.name.startsWith(AGENT_SESSION_PREFIX));

/** The sessions in a pane listing, once each, read as parseSessions reads a session listing. Pure. */
export const sessionsOf = (panes: readonly TmuxPane[], now: number): AgentSessionState[] => {
    const sessions = new Map<string, AgentSessionState>();
    for (const pane of panes) {
        const [session] = sessions.has(pane.session) ? [] : parseSessions([pane.session, pane.owner ?? "", pane.attached ? "1" : "0", pane.activity].join("\t"), now);
        if (session !== undefined) {
            sessions.set(pane.session, { ...session, key: pane.sessionKey });
        }
    }
    return [...sessions.values()];
};

// The sandbox's own session names, each retired by its own sweep: agent and job terminals, panels, the owner's web
// terminals, services, and the server's pin.
const OWN_SESSION_PREFIXES = [
    AGENT_SESSION_PREFIX,
    JOB_SESSION_PREFIX,
    PANEL_SESSION_PREFIX,
    WEB_SESSION_PREFIX,
    BROWSER_SESSION_PREFIX,
    SERVICE_SESSION_PREFIX,
];

// What a session is to the sweep (2026-10-05): one of the sandbox's own (`own`), one a conversation's agent made by hand
// with `tmux new-session` (`tagged`: bin/tmux-run's owner option, or the owner its creating shell's environment carried
// in, which terminal/tmux-server.ts has tmux copy into the session), or one nobody can name (`untagged`: a person's own,
// or a program's).
export type SessionKind = "own" | "tagged" | "untagged";

export const sessionKind = (session: Pick<AgentSessionState, "name" | "owner">): SessionKind => {
    if (session.name === HOLDER_SESSION || OWN_SESSION_PREFIXES.some((prefix) => session.name.startsWith(prefix))) {
        return "own";
    }
    return session.owner === undefined ? "untagged" : "tagged";
};

/**
 * Which hand-made sessions of an agent go this pass: one whose conversation is gone (deleted, or archived) past the
 * grace, never an attached one. `goneSince` answers undefined while the conversation stands or the registry cannot
 * tell, and nothing goes on doubt.
 */
export const reapableTaggedSessionNames = (
    sessions: readonly AgentSessionState[],
    now: number,
    { goneSince, graceMs }: { readonly goneSince: (owner: string) => number | undefined; readonly graceMs: number },
): string[] =>
    sessions
        .filter((session) => {
            if (session.attached || session.owner === undefined || sessionKind(session) !== "tagged") {
                return false;
            }
            const since = goneSince(session.owner);
            return since !== undefined && since <= now - graceMs;
        })
        .map((session) => session.name);

// The owner a hand-made session's creating shell carried in, which tmux copied into its environment; undefined when it
// carried none.
export const parseSessionOwner = (stdout: string): string | undefined => {
    const line = stdout.split("\n").find((candidate) => candidate.startsWith(`${WORKLOAD_ENV}=`));
    const owner = line?.slice(WORKLOAD_ENV.length + 1).trim();
    return owner === undefined || owner === "" ? undefined : owner;
};

export interface TerminalPolicy {
    // Since when this owner has had no run in flight; undefined means live, or not yet known to the caller.
    readonly ownerStoppedSince: (owner: string) => number | undefined;
    // Sessions of turns in flight, by name; a live turn's session is never reaped even without owner attribution.
    readonly liveNames: ReadonlySet<string>;
    readonly graceMs: number;
    // Ceiling for a session whose owner has NOT stopped; without it a working conversation holds every session it
    // ever opened, which is the one case the stop clock structurally cannot reach.
    readonly idleMs: number;
}

// Which agent sessions go this pass. Attached is absolute; an owned session goes once stopped past grace, an unowned
// one is judged by its own idle clock against the same grace, and a live owner's stale session by that clock against
// the longer ceiling.
export const reapableAgentSessionNames = (sessions: readonly AgentSessionState[], now: number, policy: TerminalPolicy): string[] =>
    sessions
        .filter((session) => {
            if (session.attached || policy.liveNames.has(session.name)) {
                return false;
            }
            if (session.owner === undefined) {
                return session.activityAt <= now - policy.graceMs;
            }
            const stoppedSince = policy.ownerStoppedSince(session.owner);
            if (stoppedSince !== undefined) {
                return stoppedSince <= now - policy.graceMs;
            }
            // Owner still working. A turn in flight is already excluded by `liveNames` above, so what is left is a
            // session the conversation has replaced and will not touch again.
            return session.activityAt <= now - policy.idleMs;
        })
        .map((session) => session.name);

// The pane pids that shield everything under them, and those of the untagged sessions, which shield only the young.
export interface PaneShields {
    readonly full: ReadonlySet<number>;
    readonly untagged: ReadonlySet<number>;
}

export const paneShields = (panes: ReadonlyMap<number, string>, sessions: readonly AgentSessionState[]): PaneShields => {
    const untaggedNames = new Set(sessions.filter((session) => sessionKind(session) === "untagged").map((session) => session.name));
    const full = new Set<number>();
    const untagged = new Set<number>();
    for (const [pid, name] of panes) {
        (untaggedNames.has(name) ? untagged : full).add(pid);
    }
    return { full, untagged };
};

