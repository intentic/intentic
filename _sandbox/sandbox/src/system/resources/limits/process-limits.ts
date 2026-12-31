import type { ReadText } from "../cgroup.js";

/* HOW MANY PROCESSES THE SANDBOX'S WORK MAY RUN (2026-12-31). Nothing limited it: with a container allowed 600, an agent's
   fork loop took all of them and the daemon answered every request that needs a process with `spawn tmux EAGAIN`. Now the
   `workload` cgroup is limited well below what the container and the machine allow, and the part of it agents' commands
   run in (`workload/agents`) below that, so a fork loop meets its own limit first: the daemon and netd, outside both, and
   the owner's terminals, in `workload/own`, still start whatever they need.

   The kernel counts threads, each as one, and the limit is sized by core because what fills it is a tool starting so many
   workers per core. Measured on this workspace's own runner (8 cores, 251 GB, ten agents at a time): a median of 262 in
   the whole sandbox, 727 at the ninetieth percentile and 3,170 at the most, over two and a half days of minutes; ten
   agents, their builds, tests and browsers never ran more than 400 per core. 2,048 per core is five times that, and small
   beside the machine's own room (2,062,379 threads there). On a small machine the machine's room decides: never more than half of what
   is allowed, for the workload, and a quarter for the containers it starts, so a quarter stays for the daemon and netd
   whatever both do.

   docker-entrypoint.sh works the same numbers out again in shell as the container starts, and its test holds the two
   together; daemon-cgroup.ts keeps them every minute after. */

const PER_CORE = 2048;
// What a machine of few cores still gets: a browser and a build together pass a thousand on their own.
const FLOOR = 8192;

export interface ProcessLimits {
    /** The whole workload: agents' commands, their runtimes, dev servers and the owner's terminals. */
    readonly workload: number;
    /** What agents' commands may take of it. */
    readonly agents: number;
    /** Containers started inside the sandbox, which the engine keeps in a cgroup beside the workload's. */
    readonly engine: number;
}

/** The limits for a machine of `cores` where no more than the least of `ceilings` may run; one that says `max` or nothing is none. */
export const processLimits = (cores: number, ceilings: readonly (string | undefined)[]): ProcessLimits => {
    const room = Math.max(FLOOR, cores * PER_CORE);
    const allowed = Math.min(...ceilings.map((text) => (/^\d+$/u.test(text?.trim() ?? "") ? Number(text) : Number.POSITIVE_INFINITY)));
    const workload = Math.min(room, Math.floor(allowed / 2));
    return { workload, agents: Math.floor((workload * 3) / 4), engine: Math.min(room, Math.floor(allowed / 4)) };
};

const hasWord = (text: string | undefined, word: string): boolean => text !== undefined && text.split(/\s+/u).includes(word);

/**
 * What the files that hold the limits should say, each named under the container's cgroup `root`; none where the host lets
 * no cgroup count processes. An image older than the workload's two halves has one leaf, which then holds the owner's
 * terminals to the same limit as the agents and still leaves the daemon its room.
 */
export const processLimitSettings = async (root: string, read: ReadText): Promise<readonly { readonly file: string; readonly value: string }[]> => {
    const [controllers, enabled, halvesEnabled, agents, engine, cpuinfo, ...ceilings] = await Promise.all(
        [
            `${root}/cgroup.controllers`,
            `${root}/cgroup.subtree_control`,
            `${root}/workload/cgroup.subtree_control`,
            `${root}/workload/agents/cgroup.procs`,
            `${root}/docker/cgroup.procs`,
            "/proc/cpuinfo",
            `${root}/pids.max`,
            "/proc/sys/kernel/pid_max",
            "/proc/sys/kernel/threads-max",
        ].map(read),
    );
    if (!hasWord(controllers, "pids")) {
        return [];
    }
    const limits = processLimits(cpuinfo?.match(/^processor/gmu)?.length ?? 0, ceilings);
    const halved = agents !== undefined;
    return [
        // A cgroup counts its children's processes only once it is told to.
        ...(hasWord(enabled, "pids") ? [] : [{ file: "cgroup.subtree_control", value: "+pids" }]),
        ...(halved && !hasWord(halvesEnabled, "pids") ? [{ file: "workload/cgroup.subtree_control", value: "+pids" }] : []),
        { file: "workload/pids.max", value: String(limits.workload) },
        ...(halved ? [{ file: "workload/agents/pids.max", value: String(limits.agents) }] : []),
        ...(engine === undefined ? [] : [{ file: "docker/pids.max", value: String(limits.engine) }]),
    ];
};
