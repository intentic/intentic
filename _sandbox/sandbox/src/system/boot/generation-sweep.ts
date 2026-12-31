import { processIdentity, sameProcess } from "@intentic/base/proc-stat";
import { readlink } from "node:fs/promises";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import { daemonGeneration, type DetachedKind } from "../../seams/workload-stamp.js";
import { readText } from "../resources/cgroup.js";
import { heldByPane } from "./leftovers.js";
import { procUnits, type ScannedProcess, scanProcesses } from "../resources/process-scan.js";

// Before boot starts work, remove processes stamped with earlier INTENTIC_DAEMON_GEN, except tmux-owned or ADOPTED_PROGRAMS survivors.
// Leave unstamped processes alone, except recognizable legacy orphan isolation anchors; all old anchors go because turns do
// not survive restart, except one whose jail still holds a background job, which does (SparedJail), and one whose agent is
// held outside the daemon and goes on (HeldAgents).
// workload/run-check commands also carry deadlines enforced by the minute reaper, regardless of their daemon generation.

// Kernel names (comm, at most 15 characters) of programs meant to survive a daemon restart, adopted rather than
// ended. dockerd and model servers normally run in a tmux panel and are spared by that already; named here for the
// child a stamped process started outside one.
const ADOPTED_PROGRAMS: ReadonlySet<string> = new Set([
    "Xvfb",
    "Xvnc",
    "openbox",
    "openconnect",
    "openvpn",
    "vpnc",
    "tor",
    "wireguard-go",
    "tailscaled",
    "dockerd",
    "containerd",
    "containerd-shim",
    "docker-proxy",
    "runc",
    "llama-server",
    "ollama",
]);

// The process as this pass reads it: the scan's fields, plus what only an anchor's fingerprint needs.
export interface GenerationCandidate {
    readonly pid: number;
    readonly ppid: number;
    readonly pgrp: number;
    readonly session?: number | undefined;
    readonly comm: string;
    readonly owner?: string | undefined;
    readonly generation?: string | undefined;
    readonly detached?: DetachedKind | undefined;
    // argv, read only for a process whose comm could make it a pre-stamp anchor.
    readonly argv?: readonly string[];
    // Whether it sits in a mount namespace other than the daemon's; read only where argv was.
    readonly ownMountNamespace?: boolean;
}

export interface GenerationPolicy {
    readonly generation: string;
    readonly selfPid: number;
    // Where an orphan is reparented to: the container's PID 1, which reaps it (docker's tini locally, netd on a hosted
    // machine, Fly's init on a VM). The daemon's parent is listed too: it is that same PID 1 on a hosted machine, and
    // elsewhere netd, which sets no subreaper, so nothing is reparented to it there.
    readonly orphanParents: ReadonlySet<number>;
    // Every live tmux pane's root pid, and the tmux server's.
    readonly panePids: ReadonlySet<number>;
    // The jails left standing for a background job still running in them.
    readonly jails?: readonly SparedJail[];
    readonly held?: HeldAgents;
}

// The agents a program outside the daemon kept running over its restart (agent/run/held), which this boot goes on with.
export interface HeldAgents {
    // Each one's holder, which leads the session of everything it started, and the process keeping its namespace open.
    readonly pids: ReadonlySet<number>;
    // The conversations they work for: what such an agent started may have left its session.
    readonly owners: ReadonlySet<string>;
}

// A jail an earlier run started that still holds an unfinished background job (agent/tools/jobs/jailed/jailed-jobs.ts), by
// the kernel's word for what is in it. Only the job is spared, with what keeps the jail standing: the turn that started it
// was cut, and its runtime and its other commands go as they would anywhere.
export interface SparedJail {
    // Every process in it, stamped or not.
    readonly members: ReadonlySet<number>;
    // The processes that hold it open, which are not all inside it, and the tmux server its jobs' panes are on.
    readonly keep: ReadonlySet<number>;
    // Each leads the session everything its job started keeps.
    readonly runners: ReadonlySet<number>;
}

type GenerationVerdict =
    | { readonly kill: true; readonly why: "anchor" | "earlier-anchor" | "earlier-run" }
    | { readonly kill: false; readonly why: "self" | "unstamped" | "this-run" | "tmux" | "adopted" | "jailed-job" | "held-agent" };

// An isolation anchor started before anchors were stamped: `sleep infinity`, leading the session `detached` gave it,
// in a mount namespace of its own, and orphaned. Each of the four alone is common; together they are an anchor.
const preStampAnchor = (candidate: GenerationCandidate, policy: GenerationPolicy): boolean =>
    candidate.generation === undefined &&
    candidate.comm === "sleep" &&
    candidate.argv?.length === 2 &&
    candidate.argv[1] === "infinity" &&
    candidate.session === candidate.pid &&
    candidate.ownMountNamespace === true &&
    policy.orphanParents.has(candidate.ppid);

const ofHeldAgent = (candidate: GenerationCandidate, parents: ReadonlyMap<number, number>, held: HeldAgents): boolean =>
    heldByPane(candidate, parents, held.pids) || (candidate.detached === undefined && candidate.owner !== undefined && held.owners.has(candidate.owner));

/** What the boot pass does with one process. Pure, so every rule above is a test. */
export const generationVerdict = (
    candidate: GenerationCandidate,
    parents: ReadonlyMap<number, number>,
    policy: GenerationPolicy,
): GenerationVerdict => {
    if (candidate.pid === policy.selfPid) {
        return { kill: false, why: "self" };
    }
    // Before any stamp is read, which a process in a jail may have dropped or rewritten.
    const jail = policy.jails?.find(({ members, keep }) => members.has(candidate.pid) || keep.has(candidate.pid));
    if (jail !== undefined) {
        return jail.keep.has(candidate.pid) || heldByPane(candidate, parents, jail.runners) ? { kill: false, why: "jailed-job" } : { kill: true, why: "earlier-run" };
    }
    if (preStampAnchor(candidate, policy)) {
        return { kill: true, why: "earlier-anchor" };
    }
    if (candidate.generation === undefined || (candidate.owner === undefined && candidate.detached === undefined)) {
        return { kill: false, why: "unstamped" };
    }
    if (candidate.generation === policy.generation) {
        return { kill: false, why: "this-run" };
    }
    if (policy.held !== undefined && ofHeldAgent(candidate, parents, policy.held)) {
        return { kill: false, why: "held-agent" };
    }
    if (candidate.detached === "isolation-anchor") {
        return { kill: true, why: "anchor" };
    }
    if (heldByPane(candidate, parents, policy.panePids)) {
        return { kill: false, why: "tmux" };
    }
    if (ADOPTED_PROGRAMS.has(candidate.comm) || candidate.comm.startsWith("tmux")) {
        return { kill: false, why: "adopted" };
    }
    return { kill: true, why: "earlier-run" };
};

// How long past its own deadline a detached child may run before the sweep ends it: its own timer is the first line,
// this is the backstop for one whose daemon died or whose kill missed.
export const DEADLINE_SLACK_MS = 30_000;

/**
 * The detached children past their own deadline, whichever daemon run started them. One already dead that its parent has
 * not collected (a zombie) is over: no signal ends it, though the kernel takes one as sent. 2026-12-23: the sweep "ended"
 * the same five of them 4,195 times in two hours, each a warning in the daemon's log.
 */
export const overdueDetached = (scanned: readonly Pick<ScannedProcess, "pid" | "stamps" | "zombie">[], now: number): number[] =>
    scanned
        .filter(({ stamps, zombie }) => zombie !== true && stamps?.deadlineAt !== undefined && stamps.detached !== undefined && stamps.deadlineAt + DEADLINE_SLACK_MS < now)
        .map(({ pid }) => pid);

const TERM_GRACE_MS = 3_000;

/** SIGTERM, then SIGKILL after a grace that nothing waits for; the whole group when it leads one. */
export const endProcess = (
    { pid, pgrp, startTimeTicks }: Pick<ScannedProcess, "pid" | "pgrp" | "startTimeTicks">,
    signal: NodeJS.Signals = "SIGTERM",
): boolean => {
    if (startTimeTicks === undefined || !sameProcess({ pid, startTimeTicks })) {
        return false;
    }
    const target = pgrp === pid ? -pid : pid;
    try {
        process.kill(target, signal);
    } catch {
        // gone already, or not ours to signal; either way nothing was ended, as false says.
        return false;
    }
    if (signal !== "SIGKILL") {
        setTimeout(() => {
            try {
                const current = processIdentity(pid);
                // A surviving group retains its number after the leader exits.
                if (current?.startTimeTicks === startTimeTicks || (!current && target < 0)) {
                    process.kill(target, "SIGKILL");
                }
            } catch {
                // gone within the grace, which is the goal.
            }
        }, TERM_GRACE_MS).unref();
    }
    return true;
};

const argvOf = async (pid: number): Promise<string[] | undefined> => {
    const raw = await readText(`/proc/${pid}/cmdline`);
    return raw === undefined ? undefined : raw.split("\0").filter((part) => part !== "");
};

// a process gone since, or one whose namespace this one may not read, is a namespace unknown.
const mountNamespace = (pid: number | "self"): Promise<string | undefined> => readlink(`/proc/${pid}/ns/mnt`).catch(() => undefined);

interface GenerationSweepDeps {
    readonly logger: Pick<Logger, "info" | "warn">;
    // Every live tmux pane's root pid; a failed listing must reject, since it spares exactly what is under them.
    readonly panePids: () => Promise<ReadonlySet<number>>;
    // The jails that still hold a background job, among these processes; absent, every jail is ended.
    readonly jails?: (scanned: readonly ScannedProcess[]) => Promise<readonly SparedJail[]>;
    // The agents still at work that this boot goes on with; absent, every agent of an earlier run is ended.
    readonly held?: HeldAgents;
    // The processes on this machine; procfs's (resources/process-scan.ts) by default.
    readonly scan?: () => Promise<ScannedProcess[]>;
}

/** Once at boot, container owner only: ends what earlier daemon runs left running outside tmux. Never rejects. */
export const sweepEarlierGenerations = async ({ logger, panePids, jails, held, scan = scanProcesses }: GenerationSweepDeps): Promise<number> => {
    if (process.platform !== "linux") {
        return 0;
    }
    try {
        const [scanned, panes, ownNamespace] = await Promise.all([scan(), panePids(), mountNamespace("self")]);
        const tmuxServers = scanned.filter((entry) => entry.comm.startsWith("tmux")).map((entry) => entry.pid);
        const policy: GenerationPolicy = {
            generation: daemonGeneration(),
            selfPid: process.pid,
            orphanParents: new Set([1, process.ppid]),
            panePids: new Set([...panes, ...tmuxServers]),
            ...opt("jails", await jails?.(scanned)),
            ...opt("held", held),
        };
        const parents = new Map(scanned.map((entry) => [entry.pid, entry.ppid]));
        const killed: { pid: number; comm: string; why: string; generation?: string | undefined }[] = [];
        for (const entry of scanned) {
            const fingerprinted = entry.comm === "sleep" && entry.stamps?.generation === undefined;
            const argv = fingerprinted ? await argvOf(entry.pid) : undefined;
            const namespace = fingerprinted ? await mountNamespace(entry.pid) : undefined;
            const verdict = generationVerdict(
                {
                    pid: entry.pid,
                    ppid: entry.ppid,
                    pgrp: entry.pgrp,
                    session: entry.session,
                    comm: entry.comm,
                    owner: entry.owner,
                    generation: entry.stamps?.generation,
                    detached: entry.stamps?.detached,
                    ...opt("argv", argv),
                    ...opt("ownMountNamespace", namespace === undefined || ownNamespace === undefined ? undefined : namespace !== ownNamespace),
                },
                parents,
                policy,
            );
            if (verdict.kill && endProcess(entry)) {
                killed.push({ pid: entry.pid, comm: entry.comm, why: verdict.why, generation: entry.stamps?.generation });
            }
        }
        if (killed.length > 0) {
            logger.info({ count: killed.length, killed: killed.slice(0, 20) }, "boot: ended processes an earlier daemon run left running");
        }
        return killed.length;
    } catch (error) {
        logger.warn({ err: error }, "boot: what earlier daemon runs left running could not be swept, it stays until the next boot");
        return 0;
    }
};

/** How long ago each process started, in ms, from the kernel's own clock; empty when procfs will not say. */
export const processAges = async (scanned: readonly Pick<ScannedProcess, "pid" | "startTimeTicks">[]): Promise<Map<number, number>> => {
    const [uptimeText, { ticksPerSecond }] = await Promise.all([readText("/proc/uptime"), procUnits()]);
    const uptimeSeconds = Number((uptimeText ?? "").trim().split(/\s+/u)[0]);
    const ages = new Map<number, number>();
    if (!Number.isFinite(uptimeSeconds)) {
        return ages;
    }
    for (const { pid, startTimeTicks } of scanned) {
        if (startTimeTicks !== undefined) {
            ages.set(pid, Math.max(0, Math.round((uptimeSeconds - startTimeTicks / ticksPerSecond) * 1000)));
        }
    }
    return ages;
};
