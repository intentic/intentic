import { forkedExec } from "@intentic/base/git";
import type { Logger } from "pino";
// Type only: a value import from system/ would close a cycle between the subsystems (daemon-boundaries).
import { type Chore, DAY_MS } from "../../system/chore-clock.js";
import { DOCKER_PANEL_KEY } from "../../ports/panel-keys.js";

// THE AGENTS' DOCKER, KEPT FROM GROWING WITHOUT END (2026-10-05). Nothing removed what the nested engine accumulates:
// every stopped container an agent left and every image a rebuild replaced stays in its data root (13 GB on one
// sandbox). Daily, while no turn runs and only while the dockerd this daemon started (or adopted at boot) is running,
// stopped containers older than a day and dangling images older than three days are pruned, as docker's own prune
// decides; a tagged image is never touched (no `--all`), nor a volume or a network. Never starts dockerd to prune: an
// engine that is not running holds nothing that grows. A compose project's containers stay, stopped or not (2026-12-19):
// a stack asleep is a deployment, and the image prune keeps the images they were made from.
//
// BUILD CACHE KEPT UNDER 5 GB (2026-11-18), least recently used first, as the CI hosts' prune keeps theirs
// (_devices/machine/src/ci-fleet/prune/prune.ts). BuildKit counts only what no image shares toward the cap and removes one
// record at a time, oldest use first, until it is under, so the newest builds stay warm; without `--all` it never takes a
// frontend or internal record. Measured on the intentic sandbox's engine that day: 14.92 GB of build cache, 10.69 GB of
// it reclaimable and 9.05 GB unshared and unused for 7 to 30 days, which nothing had ever removed. The week rule ic's
// tidy keeps for the host engine (`--filter until=168h`) took 0 B of it; an unfiltered prune took 10.65 GB, and every
// tagged image still ran.

// A RUNNER'S ENGINE, EMPTIED OF WHAT NOTHING USES ONCE THE RUNNER IS IDLE (2026-12-06). A runner holds nothing that
// must persist: every image, volume and build its turns made is made again by the next one that needs it. The daily
// prune above keeps tagged images, every volume and 5 GB of build cache, which is right for a person's sandbox and left
// omen's intentic runner with 53 GB in its engine (22.5 GB in one podman volume, 22 GB of images, 8.6 GB of a buildx
// builder's state). So a runner nobody has used for its idle window (runners/reclaim/runner-reclaim.ts) prunes what no
// container uses: every image no container was made from, every volume no container mounts, all build cache, and each
// buildx builder's own cache. A running container, and whatever one uses, is never touched; docker itself decides.

// The engine the docker capability starts (`dockerd` with no `-H`, docker.handler.ts) listens here. Named rather than
// inherited, so an agent's DOCKER_HOST or docker context can never point a prune at some other engine.
export const AGENTS_DOCKER_HOST = "unix:///var/run/docker.sock";

// What a compose project's containers carry: a stack is a deployment, so its containers are never pruned, stopped or not.
// One `label!` filter only: with several, docker skips a container only if it carries all of them (the CI host's prune
// lists and chooses instead, _devices/machine ci-fleet/prune/stopped-containers.ts).
export const STACK_LABEL = "com.docker.compose.project";

// A prune walks every container or image; generous, and still bounded.
const PRUNE_TIMEOUT_MS = 10 * 60_000;

export const DOCKER_PRUNES: readonly { readonly what: "containers" | "images" | "build cache"; readonly args: readonly string[] }[] = [
    { what: "containers", args: ["container", "prune", "--force", "--filter", "until=24h", "--filter", `label!=${STACK_LABEL}`] },
    // Dangling only: without `--all` an image some tag still names is never a candidate.
    { what: "images", args: ["image", "prune", "--force", "--filter", "until=72h"] },
    // Least recently used first, down to 5 GB of what no image shares; without `--all` a record an image shares stays.
    { what: "build cache", args: ["builder", "prune", "--force", "--max-used-space", "5GB"] },
];

// Whether now is a time to prune: no turn mid-flight (a prune contends with an agent's own docker work), and the
// agents' dockerd running under this daemon.
export const shouldPruneDocker = (liveTurns: number, dockerdRunning: boolean): boolean => liveTurns === 0 && dockerdRunning;

// docker's own summary line as it says it: `Total reclaimed space: 1.2GB` from a container or image prune, `Total:\t1.2GB`
// from buildx's prune of the build cache; undefined when it printed none.
export const reclaimedSpace = (stdout: string): string | undefined => /^Total(?: reclaimed space)?:\s*(\S.*?)\s*$/mu.exec(stdout)?.[1];

export interface DockerPruneDeps {
    // services.processes: whether the dockerd session (DOCKER_PANEL_KEY) is running, started or adopted at boot.
    readonly processes: { readonly running: (key: string) => boolean };
    readonly conversations: { readonly liveSessionIds: () => readonly string[] };
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly exec?: (
        command: string,
        args: readonly string[],
        options: { readonly timeout: number; readonly env: Readonly<Record<string, string>> },
    ) => Promise<{ readonly stdout: string }>;
}

// Each buildx builder's own cache first: a builder of the docker-container driver keeps it in its container's state
// volume, which no engine prune reaches while the builder runs. Then stopped containers a day old, so the images and
// volumes only they held go with the prunes after them. `default` is the engine's own builder, the build cache prune's.
export const runnerDockerPrunes = (builders: readonly string[]): readonly { readonly what: string; readonly args: readonly string[] }[] => [
    ...[...new Set(builders)]
        .filter((name) => name !== "" && name !== "default")
        .map((name) => ({ what: `buildx builder ${name}`, args: ["buildx", "prune", "--builder", name, "--all", "--force"] })),
    { what: "containers", args: ["container", "prune", "--force", "--filter", "until=24h"] },
    // `--all`: a tagged image too, so long as no container, running or stopped, was made from it.
    { what: "images", args: ["image", "prune", "--all", "--force"] },
    // `--all`: named volumes too, so long as no container mounts them.
    { what: "volumes", args: ["volume", "prune", "--all", "--force"] },
    { what: "build cache", args: ["builder", "prune", "--all", "--force"] },
];

// What one prune says it freed, logged; a prune that fails is logged and the rest still run.
const runPrunes = async (deps: DockerPruneDeps, prunes: readonly { readonly what: string; readonly args: readonly string[] }[]): Promise<void> => {
    const exec = deps.exec ?? forkedExec;
    for (const prune of prunes) {
        try {
            const { stdout } = await exec("docker", prune.args, { timeout: PRUNE_TIMEOUT_MS, env: { DOCKER_HOST: AGENTS_DOCKER_HOST } });
            deps.logger.info({ what: prune.what, reclaimed: reclaimedSpace(stdout) ?? "0B" }, "docker: pruned what the agents' engine no longer uses");
        } catch (error) {
            deps.logger.warn({ err: error, what: prune.what }, "docker: prune failed, the next one tries again");
        }
    }
};

// A runner's prune, once it is idle: only while the engine this daemon started runs (it is never started to prune)
// and no turn runs; answers whether it ran. The builders are listed first; a buildx too old to list them leaves their
// caches where they are.
export const pruneRunnerDocker = async (deps: DockerPruneDeps): Promise<boolean> => {
    if (!shouldPruneDocker(deps.conversations.liveSessionIds().length, deps.processes.running(DOCKER_PANEL_KEY))) {
        return false;
    }
    const exec = deps.exec ?? forkedExec;
    let builders: string[] = [];
    try {
        const { stdout } = await exec("docker", ["buildx", "ls", "--format", "{{.Name}}"], { timeout: PRUNE_TIMEOUT_MS, env: { DOCKER_HOST: AGENTS_DOCKER_HOST } });
        builders = stdout.split("\n").map((line) => line.trim());
    } catch (error) {
        deps.logger.warn({ err: error }, "docker: could not list the buildx builders, their caches stay this time");
    }
    await runPrunes(deps, runnerDockerPrunes(builders));
    return true;
};

// Daily, held back while turns run or the engine is down; container-scoped, since the engine is the container's.
export const dockerPruneChore = (deps: DockerPruneDeps): Chore => ({
    name: "docker-prune",
    everyMs: DAY_MS,
    when: () => shouldPruneDocker(deps.conversations.liveSessionIds().length, deps.processes.running(DOCKER_PANEL_KEY)),
    run: async () => await runPrunes(deps, DOCKER_PRUNES),
});
