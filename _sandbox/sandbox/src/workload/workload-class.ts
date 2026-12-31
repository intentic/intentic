import {
    type ChildProcess,
    type ChildProcessByStdio,
    spawn,
    type SpawnOptions,
    type SpawnOptionsWithStdioTuple,
    type StdioNull,
    type StdioPipe,
} from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { getPriority, setPriority } from "node:os";
import type { Readable, Writable } from "node:stream";
import { sleep } from "@intentic/base/async";
import { forkedExec } from "@intentic/base/git";
import { nativeAccel } from "../seams/native-accel.js";
import { childEnv } from "./child-env.js";

// What a process is to this sandbox, decided by whoever spawned it and applied as it starts: its CPU niceness, its IO
// class and its rank for the kernel's OOM killer. Children inherit all three at fork, so a class set on a runtime, a
// panel's shell or an agent's command covers everything they go on to start. Nothing reads a command line for this: a
// runtime launched as `npx some-agent` is a runtime because the runtime adapter started it. Anything the daemon starts
// without a class (git, one-shot probes, the tmux server and the terminals under it) stays with the daemon's own tier.

// oom_score_adj raised above the daemon's 0. The kernel counts 100 points as a tenth of the memory it weighs (limit plus
// swap), so a tier outranks any size gap short of that, and within one tier the biggest still goes first.
export const OOM_SCORE = {
    // A turn's own runtime: a person's, or the top of a fan-out whose loss orphans every child it supervises.
    turn: 100,
    // Added per spawn level, so a child goes before its parent and a grandchild before both.
    perSpawnLevel: 100,
    // A helper the daemon restarts or reopens (gateway, translator, search engine, browser backend, a panel's server):
    // losing one costs a restart.
    service: 500,
    // An agent's shell command or a dependency install: the tool call ends 137 and the agent reads it, or the install
    // is run again.
    command: 600,
    // A build, test or typecheck the heavy-command rules matched: the peak consumer, and the cheapest thing to run again.
    heavy: 800,
} as const;

// Spawn levels that still rank below a service; anything deeper shares the last of them.
const RANKED_LEVELS = (OOM_SCORE.service - OOM_SCORE.turn) / OOM_SCORE.perSpawnLevel - 1;

export type Workload =
    // A turn's runtime (Claude CLI, codex app-server, an ACP or pi agent), at the depth of the spawn tree it serves.
    | { readonly class: "agentRuntime"; readonly spawnDepth: number }
    // A process the daemon supervises and restarts: extension gateways, the translator, backends.
    | { readonly class: "service" }
    // A service everything else relies on, which must not be ended for memory something else used up: the extensions' host
    // and the model translator. Small ones only, since what they hold comes out of the room kept for the daemon.
    | { readonly class: "helper" }
    // A panel's pane: a dev server or operator app the owner runs from the sidebar.
    | { readonly class: "panel" }
    // A dependency install the daemon runs in a panel pane.
    | { readonly class: "install" }
    // An agent's shell command, as tmux-run runs it.
    | { readonly class: "command" }
    // An agent's command a heavy-command rule matched: a build, test or typecheck.
    | { readonly class: "toolchain" };

// What is admitted by the memory budget (resource-budget.ts); a helper starts whatever there is, on the daemon's own room.
export type WorkloadClass = Exclude<Workload["class"], "helper">;

export interface WorkloadPriority {
    // The niceness the class runs at; only ever raised.
    readonly nice: number;
    // Best-effort IO at its lowest level (`ionice -c 2 -n 7`), for the classes that must not starve the rest of the disk.
    readonly lowIo: boolean;
    readonly oomScoreAdj: number;
}

// netd renices every direct child of the daemon to 10 as well; a class never asks for less.
const WORKLOAD_NICE = 10;
const COMMAND_NICE = 19;

const PRIORITY: Readonly<Record<Exclude<Workload["class"], "agentRuntime">, WorkloadPriority>> = {
    service: { nice: WORKLOAD_NICE, lowIo: false, oomScoreAdj: OOM_SCORE.service },
    helper: { nice: WORKLOAD_NICE, lowIo: false, oomScoreAdj: OOM_SCORE.service },
    panel: { nice: WORKLOAD_NICE, lowIo: false, oomScoreAdj: OOM_SCORE.service },
    install: { nice: WORKLOAD_NICE, lowIo: true, oomScoreAdj: OOM_SCORE.command },
    command: { nice: COMMAND_NICE, lowIo: true, oomScoreAdj: OOM_SCORE.command },
    toolchain: { nice: COMMAND_NICE, lowIo: true, oomScoreAdj: OOM_SCORE.heavy },
};

export const priorityOf = (workload: Workload): WorkloadPriority =>
    workload.class === "agentRuntime"
        ? {
              nice: WORKLOAD_NICE,
              lowIo: false,
              oomScoreAdj: OOM_SCORE.turn + OOM_SCORE.perSpawnLevel * Math.min(Math.max(0, workload.spawnDepth), RANKED_LEVELS),
          }
        : PRIORITY[workload.class];

// Never lowered: a process that already ranks as killable as asked (Chrome raises its own renderers) keeps its own.
export const raisedScore = (current: number, wanted: number): number | undefined => (current >= wanted ? undefined : wanted);

const raiseOomScore = (pid: number, wanted: number): void => {
    const path = `/proc/${String(pid)}/oom_score_adj`;
    try {
        // allow(daemon-sync-io): one number of /proc, and set before this returns: what the process forks meanwhile would miss it
        const next = raisedScore(Number(readFileSync(path, "utf8").trim()), wanted);
        if (next !== undefined) {
            // allow(daemon-sync-io): as above
            writeFileSync(path, String(next));
        }
    } catch {
        // gone already, or procfs is hidden by a hardened runtime; the kernel then weighs size alone.
    }
};

const raiseNice = (pid: number, wanted: number): void => {
    try {
        if (getPriority(pid) < wanted) {
            setPriority(pid, wanted);
        }
    } catch {
        // gone already, so nothing forked from it is left to cover.
    }
};

// `ionice -c 2 -n 7`: best-effort IO at its lowest level. Node has no call for it, so without the native addon it takes a
// process of its own.
const IO_CLASS_BEST_EFFORT = 2;
const IO_LEVEL_LOWEST = 7;

// Where agents' commands are counted, apart from the owner's terminals and everything else (system/resources/limits/
// process-limits.ts). The path is the container's own cgroup namespace's, the only one an entrypoint makes it in.
const WORKLOAD_HALF = { agents: "/sys/fs/cgroup/workload/agents/cgroup.procs", own: "/sys/fs/cgroup/workload/own/cgroup.procs" } as const;
const COUNTED_AS_AGENTS: ReadonlySet<Workload["class"]> = new Set(["command", "toolchain"]);

// A cgroup beside the workload's, so what is in it is none of the processes the kernel chooses among when the workload has
// used up its memory (docker-entrypoint.sh, 2026-12-31). No rank says that: ranked behind every build, the extensions were
// still ended with one now and then, and before every program of the owner's terminal, which nobody ranks.
const HELPERS = "/sys/fs/cgroup/helpers/cgroup.procs";

const moveInto =
    (procs: string) =>
    (pid: number): void => {
        try {
            // allow(daemon-sync-io): one write to a cgroup file, made before the child forks.
            writeFileSync(procs, String(pid), { flag: "r+" });
        } catch {
            // no such cgroup (a laptop, an older image, a host that counts no processes), or the process is gone already.
        }
    };

/** Counts a process, and all it starts from here on, among the ones agents' commands may run. */
export const countAsAgents = moveInto(WORKLOAD_HALF.agents);

// A fenced turn's panes are on a tmux server its own runtime starts inside the turn's sandbox (conversations/worktrees/
// turn-sandbox.ts), so its commands are its runtime's descendants, and the whole of it is counted as they are.
const FENCED_TMUX_ENV = "INTENTIC_TMUX_SOCKET";

/** Counts it with the rest of the sandbox's work: the owner's terminals, dev servers and the agents' runtimes. */
export const countAsOwn = moveInto(WORKLOAD_HALF.own);

const keepApart = moveInto(HELPERS);

/**
 * Puts a process that has not yet started its work in its class. The rank and niceness land synchronously, in the call, so a
 * caller that applies it right after spawn (spawnAs) or before typing into a pane (managed panels) covers everything
 * the process forks. So does the IO class where the native addon is; elsewhere it lands when the returned promise settles.
 */
export const applyWorkload = async (pid: number, workload: Workload): Promise<void> => {
    if (process.platform !== "linux") {
        return;
    }
    const priority = priorityOf(workload);
    raiseOomScore(pid, priority.oomScoreAdj);
    raiseNice(pid, priority.nice);
    if (COUNTED_AS_AGENTS.has(workload.class)) {
        countAsAgents(pid);
    }
    if (workload.class === "helper") {
        keepApart(pid);
    }
    if (priority.lowIo && nativeAccel()?.setIoPriority(pid, IO_CLASS_BEST_EFFORT, IO_LEVEL_LOWEST) !== true) {
        await forkedExec("ionice", ["-c", String(IO_CLASS_BEST_EFFORT), "-n", String(IO_LEVEL_LOWEST), "-p", String(pid)])
            // no ionice on this machine, or the process is gone; it then shares the disk like the rest.
            .catch(() => undefined);
    }
};

/**
 * `spawn`, with the child put in its class before the call returns. Node's spawn returns once the child has exec'd, and
 * nothing it runs forks within the microseconds between that and the procfs write, so its whole tree inherits the class.
 */
export function spawnAs(
    workload: Workload,
    command: string,
    args: readonly string[],
    options: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe>,
): ChildProcessByStdio<Writable, Readable, Readable>;
export function spawnAs(
    workload: Workload,
    command: string,
    args: readonly string[],
    options: SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe>,
): ChildProcessByStdio<null, Readable, Readable>;
export function spawnAs(workload: Workload, command: string, args: readonly string[], options: SpawnOptions): ChildProcess;
export function spawnAs(workload: Workload, command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
    const child = spawn(command, args, { ...options, env: childEnv(options.env) });
    if (child.pid !== undefined) {
        void applyWorkload(child.pid, workload);
        if ((options.env?.[FENCED_TMUX_ENV] ?? "") !== "") {
            countAsAgents(child.pid);
        }
    }
    return child;
}

/**
 * The same class as a shell prefix, for a command line tmux-run runs in a pane the daemon did not fork. `nice` takes an
 * increment, and every class a prefix renders sits at the ceiling of 19, so it lands there from any pane's niceness.
 */
export const shellPrefix = (workload: Workload): string => {
    const priority = priorityOf(workload);
    return `nice -n ${String(priority.nice)} ${priority.lowIo ? "ionice -c 2 -n 7 " : ""}choom -n ${String(priority.oomScoreAdj)} -- `;
};

// Set in the environment of a child whose pid may later be handed to something else (OpenCode's server, or a child
// spawned through a library with no spawn hook), so the child it started can be told apart from every other.
export const SPAWN_STAMP_ENV = "INTENTIC_SPAWN_STAMP";

const ownChildren = (): number[] => {
    try {
        // allow(daemon-sync-io): this process's own lines of /proc, answered from kernel memory, before a child just spawned forks
        return readdirSync("/proc/self/task").flatMap((task) =>
            // allow(daemon-sync-io): as above
            readFileSync(`/proc/self/task/${task}/children`, "utf8").trim().split(/\s+/u).filter(Boolean).map(Number),
        );
    } catch {
        // no procfs (a laptop's dev daemon), so no child to find and nothing to class
        return [];
    }
};

// The environment of a process that still is the one a stamped spawn started (or one it started in turn, which inherits
// the stamp): a pid the kernel handed to anything else since does not carry it.
const stampedEnviron = (pid: number, stamp: string): readonly string[] | undefined => {
    try {
        // allow(daemon-sync-io): as above, one child's environment
        const environ = readFileSync(`/proc/${String(pid)}/environ`, "utf8").split("\0");
        return environ.includes(`${SPAWN_STAMP_ENV}=${stamp}`) ? environ : undefined;
    } catch {
        // a child that exited between the listing and the read is not the one just spawned
        return undefined;
    }
};

// How long a stamped child is looked for. A spawn can hand back before the child's exec (bun's does: run 36855669502),
// and until then its environ is still this process's own, without the stamp; the exec lands within milliseconds.
const STAMP_SEARCH_MS = 2_000;
const STAMP_POLL_MS = 10;

/**
 * Puts the child this process just spawned with `SPAWN_STAMP_ENV=stamp` in its environment in its class, found among
 * this process's own children by that stamp. Called right after the spawning call returns, like spawnAs, so what the
 * child forks later inherits the class. Looks again until the child has exec'd, for STAMP_SEARCH_MS at most. Resolves
 * to the pid it classed, or undefined when none carried the stamp; never rejects.
 */
export const applyToStampedChild = async (stamp: string, workload: Workload): Promise<number | undefined> => {
    if (process.platform !== "linux") {
        return undefined;
    }
    const deadline = Date.now() + STAMP_SEARCH_MS;
    // allow(product-polling): the stamped grandchild's exec has no event; bounded by STAMP_SEARCH_MS.
    for (;;) {
        for (const pid of ownChildren()) {
            const environ = stampedEnviron(pid, stamp);
            if (environ !== undefined) {
                void applyWorkload(pid, workload);
                if (environ.some((entry) => entry.startsWith(`${FENCED_TMUX_ENV}=/`))) {
                    countAsAgents(pid);
                }
                return pid;
            }
        }
        if (Date.now() >= deadline) {
            return undefined;
        }
        await sleep(STAMP_POLL_MS);
    }
};
