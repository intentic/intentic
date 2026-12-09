import { errorMessage } from "@intentic/base/errors";
import type { CiRunner } from "@intentic/sandbox-contract/schemas/ci-fleet";
import type { FleetContext } from "../context.js";
import { readWorkers } from "../discover.js";

/* JOB CONTAINERS LEFT RUNNING AFTER THEIR JOB. A job's runner stops and removes its container as the job ends, and when
   the engine is not answering at that moment (`Cannot connect to the Docker daemon`, `Docker rm fail`) the container
   stays up with everything in it still running. On omen on 2026-12-09 two cancelled verify jobs' containers went on
   burning 17.5 GB and the CPU for two hours after GitHub cancelled them (load 228), so the next run's jobs starved past
   their timeout too and left their own containers behind: main's CI could not pass until they were stopped by hand.
   A container is one of these when its name is a job container's (`<job guid>_<image>_<6 hex>`, as the runner names
   them), it bind-mounts a runner's folder, and that runner has no Runner.Worker: a job's worker starts before its
   container and ends after it. Seen so on two rounds in a row, and asked once more just before, it is stopped (not
   removed: the host prune, or wsl-maintenance.ps1 on omen, removes stopped CI containers a day later). */

const DOCKER_ASK_MS = 20_000;
const STOP_GRACE_SECONDS = "10";

export const RUNNING_LS_ARGS: readonly string[] = ["container", "ls", "--no-trunc", "--filter", "status=running", "--format", "{{.ID}}\t{{.Names}}"];
const INSPECT_FORMAT = "{{.Id}}\t{{.Name}}\t{{range .Mounts}}{{.Source}}|{{end}}";

// The runner's own name for a job (or service) container: the job's guid without dashes, the image, six hex digits.
const JOB_CONTAINER = /^\/?[0-9a-f]{32}_[^\s/]+_[0-9a-f]{6}$/u;

export interface JobContainer {
    readonly id: string;
    readonly name: string;
    // The runner whose folder it mounts.
    readonly runner: string;
}

/** The running containers named as job containers, from `docker container ls` with RUNNING_LS_ARGS. */
export const jobContainerIds = (stdout: string): string[] =>
    stdout
        .split(/\r?\n/u)
        .map((line) => line.split("\t"))
        .filter(([id = "", name = ""]) => id !== "" && JOB_CONTAINER.test(name))
        .map(([id = ""]) => id);

/** Each inspected job container with the runner whose folder one of its bind mounts is under; one under no runner's
 *  folder is not this fleet's and is left out. */
export const jobContainersOf = (inspected: string, runners: readonly CiRunner[]): JobContainer[] => {
    const found: JobContainer[] = [];
    for (const line of inspected.split(/\r?\n/u)) {
        const [id = "", name = "", mounts = ""] = line.split("\t");
        const sources = mounts.split("|").filter((source) => source !== "");
        const runner = runners.find((candidate) => sources.some((source) => source === candidate.dir || source.startsWith(`${candidate.dir}/`)));
        if (id !== "" && runner !== undefined) {
            found.push({ id, name: name.replace(/^\//u, ""), runner: runner.name });
        }
    }
    return found;
};

/** The containers to stop this round: those whose runner has no job now and that were already such last round.
 *  `seen` is rewritten to this round's strays. */
export const straysToStop = (containers: readonly JobContainer[], runners: readonly CiRunner[], seen: Set<string>): JobContainer[] => {
    const idle = new Set(runners.filter((runner) => !runner.busy).map((runner) => runner.name));
    const strays = containers.filter((container) => idle.has(container.runner));
    const due = strays.filter((container) => seen.has(container.id));
    seen.clear();
    for (const container of strays) {
        seen.add(container.id);
    }
    return due;
};

/** One round: stops the job containers left running after their job, a line for each; nothing when docker does not
 *  answer (a host without it, or an engine down, which a later round finds again). */
export const stopStrayContainers = async (context: FleetContext, runners: readonly CiRunner[], seen: Set<string>): Promise<string[]> => {
    const listed = await context.sys.run("docker", RUNNING_LS_ARGS, { timeoutMs: DOCKER_ASK_MS });
    const ids = listed.status === 0 ? jobContainerIds(listed.stdout) : [];
    if (ids.length === 0) {
        seen.clear();
        return [];
    }
    const inspected = await context.sys.run("docker", ["container", "inspect", "--format", INSPECT_FORMAT, ...ids], { timeoutMs: DOCKER_ASK_MS });
    if (inspected.status !== 0) {
        return [];
    }
    const due = straysToStop(jobContainersOf(inspected.stdout, runners), runners, seen);
    if (due.length === 0) {
        return [];
    }
    const lines: string[] = [];
    const release = context.busy.hold();
    try {
        // a job may have reached the runner since discovery: its new container would not be on the list, but ask anyway
        const working = await readWorkers(context.sys);
        for (const container of due) {
            const runner = runners.find((candidate) => candidate.name === container.runner);
            if (runner === undefined || working.has(runner.dir)) {
                continue;
            }
            const stopped = await context.sys.run("docker", ["container", "stop", "-t", STOP_GRACE_SECONDS, container.id], { timeoutMs: DOCKER_ASK_MS * 3 });
            const line =
                stopped.status === 0
                    ? `stopped ${container.name}, a job container of ${container.runner} still running with no job on its runner`
                    : `could not stop ${container.name}, a job container of ${container.runner} still running with no job on its runner (again next round): ${`${stopped.stderr}${stopped.stdout}`.trim() || `exit ${String(stopped.status)}`}`;
            context.log(`keeper: ${line}`);
            lines.push(line);
        }
    } catch (error) {
        const line = `could not check the job containers left running (again next round): ${errorMessage(error)}`;
        context.log(`keeper: ${line}`);
        lines.push(line);
    } finally {
        release();
    }
    return lines;
};
