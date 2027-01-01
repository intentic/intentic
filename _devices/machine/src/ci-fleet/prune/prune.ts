import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import type { CiFleetPass } from "@intentic/sandbox-contract/schemas/ci-fleet";
import type { Rounds } from "../../device/sandbox-rounds/ic-rounds.js";
import { startRounds } from "../../device/sandbox-rounds/ic-rounds.js";
import type { ExecResult } from "../../sync/exec.js";
import { type FleetContext, keptPass } from "../context.js";
import { readWorkers } from "../discover.js";
import { runJanitorPass } from "../janitor/janitor.js";
import { gb, lstatOf } from "../janitor/janitor-fs.js";
import { finishPass, newPassRecord, type PassRecord } from "../janitor/pass-record.js";
import { driveName, watchedDrive } from "../keeper/disk-hold.js";
import type { DiskSpace } from "../sys.js";
import { CONTAINER_LS_ARGS, type ImageRecord, imageOf, NETWORK_LS_ARGS, networksToRemove, planContainers, planImages, volumesLeftAlone } from "./ci-leftovers.js";
import { diskLines, writeDiskReport } from "./disk-report.js";
import type { PruneConfig } from "./prune-config.js";
import { type ComposeStack, MADE_FROM_FORMAT, readMadeFrom } from "./compose-images.js";
import { onWindows, trimDisks } from "./trim.js";

/* THE DISK'S ONE KEEPER ON A COMPUTER THAT RUNS CI (2026-12-22): what jobs leave in Docker, removed every quarter of an
   hour by the root service that is up whenever the runners are, with nobody signed in and while they work.

   omen's C: had filled four times, and every time a different job was made responsible for it: a script on Windows, a
   reconciler's low-disk branch, the machine agent's reserve. Each of them stood on something that was not there when it
   mattered (a signed-in session, an idle fleet, an agent new enough), and each was written believing another covered the
   rest. This service was the one thing that never stopped running, and it was told to leave Docker alone. So it owns the
   drive CI's work lands on, whichever that is: `/` on a Linux host, C: from a WSL distro, whose Docker is Docker Desktop's.
   The janitor beside it (janitor/) owns the runners' folders and /ci-cache.

   Every pass removes what is past its keep, by name and beside running jobs (ci-leftovers.ts says what is CI's and why
   that is safe). With the drive under its line (`shortPercent`) it takes everything a job can fetch or build again, calls
   the janitor, and says so. Then it trims, inside WSL, and writes the disk report (disk-report.ts), which is how the
   owner hears that upkeep stopped, failed or was not enough. A step that fails costs that step and is in the report. */

const PRUNE_EVERY_MS = 15 * 60_000;
// Soon after the service starts: a computer that comes back full should not wait a quarter of an hour.
const PRUNE_FIRST_MS = 3 * 60_000;
// Listing under a busy fleet has taken a minute (omen, 2026-12-22, load 22).
const DOCKER_ASK_MS = 3 * 60_000;
const DOCKER_VERSION_MS = 60_000;
// A removal on a full disk takes minutes; one that takes longer than this is wedged.
const DOCKER_REMOVE_MS = 30 * 60_000;
// How many images one inspect or removal names, so an answer fits and a wedged one costs a batch.
const BATCH = 20;
// The janitor runs hourly; a short drive brings its next pass forward, but not to every quarter of an hour.
const JANITOR_AGAIN_MS = 30 * 60_000;
// Names one line quotes before it only counts the rest.
const NAMED = 6;

// A prune's line for having removed nothing, and the header over what it did: noise in a journal.
const QUIET = /^(Total reclaimed space: 0B|Total:\s+0B|Deleted (Images|Containers|Networks|Volumes|build cache objects):)$/u;

export interface PruneOptions {
    readonly dryRun: boolean;
    // Where Windows' copy of the disk report goes; a test hands its own.
    readonly windowsDir?: string;
}

interface PruneRun {
    readonly context: FleetContext;
    readonly config: PruneConfig;
    readonly record: PassRecord;
    readonly now: number;
    readonly drive: string;
    readonly jobsRunning: boolean;
    readonly short: boolean;
    readonly problems: string[];
    readonly leftAlone: string[];
}

const named = (names: readonly string[]): string =>
    names.length <= NAMED ? names.join(", ") : `${names.slice(0, NAMED).join(", ")} and ${names.length - NAMED} more`;

const batches = <T>(items: readonly T[]): T[][] => Array.from({ length: Math.ceil(items.length / BATCH) }, (_unused, index) => items.slice(index * BATCH, (index + 1) * BATCH));

const lines = (text: string): string[] => text.split(/\r?\n/u).filter((line) => line.trim() !== "");

const failure = (what: string, result: ExecResult): Error => {
    const said = `${result.stderr}\n${result.stdout}`.split(/\r?\n/u).find((line) => line.trim() !== "")?.trim();
    return new Error(`${what} ${result.status === null ? "did not finish" : `failed (exit ${result.status})`}${said === undefined ? "" : `: ${said}`}`);
};

const ask = async (run: PruneRun, args: readonly string[]): Promise<string> => {
    const result = await run.context.sys.run("docker", args, { timeoutMs: DOCKER_ASK_MS });
    if (result.status !== 0) {
        throw failure(`docker ${args.slice(0, 2).join(" ")}`, result);
    }
    return result.stdout;
};

// What a running job did first between the listing and the removal: it removed its own container or network, or joined one.
const OVERTAKEN = /no such (?:container|network|volume|image|object)|network \S+ not found|has active endpoints/iu;
const overtaken = (stderr: string): boolean => lines(stderr).length > 0 && lines(stderr).every((line) => OVERTAKEN.test(line));

/** One docker command that changes something: said in a dry run, run otherwise, with what it printed (but its noise). */
const change = async (run: PruneRun, args: readonly string[]): Promise<void> => {
    if (run.record.dryRun) {
        run.record.say(`would run: docker ${args.join(" ")}`);
        return;
    }
    const result = await run.context.sys.run("docker", args, { timeoutMs: DOCKER_REMOVE_MS });
    if (result.status !== 0 && !overtaken(result.stderr)) {
        throw failure(`docker ${args.slice(0, 2).join(" ")}`, result);
    }
    const reclaimed = `${result.stdout}\n${result.stderr}`.split(/\r?\n/u).findLast((line) => line.startsWith("Total") && !QUIET.test(line));
    if (reclaimed !== undefined) {
        run.record.say(`docker ${args.slice(0, 2).join(" ")}: ${reclaimed.trim()}`);
    }
};

// `docker … inspect` of ids listed a moment ago. One that went meanwhile is an error of docker's and an answer here: a job's
// container lives for seconds. Any other failure is the step's.
const inspect = async (run: PruneRun, kind: "container" | "image", ids: readonly string[], format: string): Promise<string[]> => {
    const rows: string[] = [];
    for (const batch of batches(ids)) {
        // a batch at a time: one engine answers them all
        const result = await run.context.sys.run("docker", [kind, "inspect", "--format", format, ...batch], { timeoutMs: DOCKER_ASK_MS });
        if (result.status !== 0 && !overtaken(result.stderr)) {
            throw failure(`docker ${kind} inspect`, result);
        }
        rows.push(...lines(result.stdout));
    }
    return rows;
};

/* -- each pass's steps ---------------------------------------------------------------------------------------------- */

const pruneContainers = async (run: PruneRun): Promise<void> => {
    const plan = planContainers(await ask(run, CONTAINER_LS_ARGS), run.now, run.config);
    if (plan.notOurs.length > 0) {
        run.leftAlone.push(`${plan.notOurs.length} stopped container(s) that are not CI's: ${named(plan.notOurs)}`);
    }
    if (plan.remove.length > 0) {
        await change(run, ["container", "rm", ...plan.remove.map((container) => container.id)]);
        if (!run.record.dryRun) {
            run.record.say(`removed ${plan.remove.length} stopped CI container(s): ${named(plan.remove.map((container) => container.name))}`);
        }
    }
};

const pruneNetworks = async (run: PruneRun): Promise<void> => {
    const ids = networksToRemove(await ask(run, NETWORK_LS_ARGS), run.now, run.config);
    if (ids.length > 0) {
        await change(run, ["network", "rm", ...ids]);
    }
};

// Anonymous volumes, and of the named ones only what testcontainers made. Never `-a` over everything: a named volume is
// unreferenced whenever its stack's container is gone, and it holds that deployment's data. A postgres service container
// leaves one per job, since the runner removes the container and not its volume.
const pruneVolumes = async (run: PruneRun): Promise<void> => {
    await change(run, ["volume", "prune", "-f"]);
    await change(run, ["volume", "prune", "-af", "--filter", "label=org.testcontainers=true"]);
    const others = volumesLeftAlone(await ask(run, ["volume", "ls", "-q", "--filter", "dangling=true"]));
    if (others.length > 0) {
        run.leftAlone.push(`${others.length} unused named volume(s) that are not CI's: ${named(others)}`);
    }
};

// An image a stack names but never pulled, or under a name docker does not take: neither is one this pass could remove.
const NO_IMAGE_HERE = /no such image|invalid reference format/iu;

// The ids of the images the compose stacks here name, started or not (compose-images.ts). A stack whose file does not read
// any more (a checkout since deleted) is said and passed over: held against every image, it would stop this upkeep for
// good. One that got no answer in time is this pass's end for images: the next pass asks again.
const stackImages = async (run: PruneRun, stacks: readonly ComposeStack[]): Promise<string[]> => {
    const names = new Set<string>();
    const results = await Promise.all(
        stacks.map(async ({ project, imagesArgs }) => ({
            project,
            result: await run.context.sys.run("docker", imagesArgs, { timeoutMs: DOCKER_ASK_MS }),
        })),
    );
    for (const { project, result } of results) {
        const reading = `reading which images the compose stack ${project} names`;
        if (result.status === null) {
            throw failure(reading, result);
        }
        if (result.status !== 0) {
            run.record.say(`${failure(reading, result).message}; one it has not started counts as unused`);
            continue;
        }
        for (const name of lines(result.stdout)) {
            names.add(name.trim());
        }
    }
    const ids: string[] = [];
    for (const batch of batches([...names])) {
        const result = await run.context.sys.run("docker", ["image", "inspect", "--format", "{{.Id}}", ...batch], { timeoutMs: DOCKER_ASK_MS });
        if (result.status !== 0 && !(lines(result.stderr).length > 0 && lines(result.stderr).every((line) => NO_IMAGE_HERE.test(line)))) {
            throw failure("docker image inspect", result);
        }
        ids.push(...lines(result.stdout).map((id) => id.trim()));
    }
    return ids;
};

// Every image the engine has, and which of them are in use: a container, running or not, was made from it, or a compose
// stack names it. The containers last, so one made while the images were read counts.
const readImages = async (run: PruneRun): Promise<{ readonly images: ImageRecord[]; readonly used: Set<string> }> => {
    const [driverStatus, listedIds] = await Promise.all([
        ask(run, ["info", "--format", "{{json .DriverStatus}}"]),
        ask(run, ["image", "ls", "-q", "--no-trunc"]),
    ]);
    const containerdStore = driverStatus.includes("io.containerd.snapshotter");
    const ids = [...new Set(lines(listedIds))];
    const images = (await inspect(run, "image", ids, "{{json .}}")).map((line) => imageOf(line, containerdStore)).filter((image) => image !== undefined);
    const containers = lines(await ask(run, ["container", "ls", "-aq", "--no-trunc"]));
    const { used, stacks } = readMadeFrom(await inspect(run, "container", containers, MADE_FROM_FORMAT));
    return { images, used: new Set([...used, ...(await stackImages(run, stacks))]) };
};

const pruneImages = async (run: PruneRun): Promise<void> => {
    const { images, used } = await readImages(run);
    const plan = planImages(images, used, { now: run.now, config: run.config, short: run.short, jobsRunning: run.jobsRunning });
    if (plan.notOurs.length > 0) {
        const bytes = plan.notOurs.reduce((sum, image) => sum + image.bytes, 0);
        run.leftAlone.push(`${plan.notOurs.length} unused image(s) built here, up to ${gb(bytes)} GB: ${named(plan.notOurs.map((image) => image.refs[0] ?? image.id))}`);
    }
    if (plan.waiting > 0) {
        run.record.say(`images: ${plan.waiting} due wait for a moment with no job running, since docker does not say when they were pulled`);
    }
    if (run.record.dryRun) {
        for (const { image, names, why } of plan.remove) {
            run.record.say(`would remove image ${names.join(" ")} (${gb(image.bytes)} GB): ${why}`);
        }
        return;
    }
    const removed: string[] = [];
    for (const batch of batches(plan.remove)) {
        // a batch at a time, and never with --force: docker refuses one a container was made from since the reading
        const result = await run.context.sys.run("docker", ["image", "rm", ...batch.flatMap((removal) => [...removal.names])], { timeoutMs: DOCKER_REMOVE_MS });
        if (result.status === null) {
            throw failure("docker image rm", result);
        }
        removed.push(...lines(result.stdout).flatMap((line) => /^Untagged: (.+)$/u.exec(line.trim())?.[1] ?? []));
        for (const line of lines(result.stderr).filter((text) => !/no such image/iu.test(text))) {
            run.record.say(`  ${line.trim()}`);
        }
    }
    if (removed.length > 0) {
        run.record.say(`removed ${plan.remove.length} image(s): ${named(removed)}`);
    }
};

// BuildKit never removes a record a build is using. The publishing builder's own state is the janitor's to cap
// (janitor/buildkit.ts), until the drive is short.
const pruneBuildCache = async (run: PruneRun): Promise<void> => {
    await change(run, run.short ? ["builder", "prune", "-af"] : ["builder", "prune", "-f", "--max-used-space", run.config.buildCacheMax]);
    const builder = run.context.config.janitor.buildkitContainer;
    if (run.short && lines(await ask(run, ["container", "ls", "-q", "--filter", `name=^${builder}$`])).length > 0) {
        await change(run, ["exec", builder, "buildctl", "prune", "--all"]);
    }
};

// setup-linux-runner.sh downloads one tarball per runner version; the newest is kept.
const pruneRunnerTarballs = async (run: PruneRun): Promise<void> => {
    const cache = run.config.runnerCache;
    const names = ((await readdir(cache).catch(undefinedIfMissing)) ?? []).filter((name) => /^actions-runner-linux-.*\.tar\.gz$/u.test(name));
    const dated = await Promise.all(names.map(async (name) => ({ path: join(cache, name), stats: await lstatOf(join(cache, name)) })));
    const newestFirst = dated.filter((entry) => entry.stats !== undefined).toSorted((a, b) => (b.stats?.mtimeMs ?? 0) - (a.stats?.mtimeMs ?? 0));
    for (const { path } of newestFirst.slice(1)) {
        if (run.record.dryRun) {
            run.record.say(`would run: rm -f -- ${path}`);
            continue;
        }
        // one small unlink each
        await rm(path, { force: true });
        run.record.say(`removed ${path}: a runner tarball a newer one superseded`);
    }
};

// A daemon.json change setup-linux-runner.sh left for an idle moment. A restart stops every container that live-restore
// does not keep, so only with no job running.
const restartDockerIfAsked = async (run: PruneRun): Promise<void> => {
    const flag = join(run.context.config.stateDir, "docker-restart-pending");
    if (run.record.dryRun || (await lstatOf(flag)) === undefined || (await readWorkers(run.context.sys)).size > 0) {
        return;
    }
    run.record.say("restarting docker for its new daemon.json");
    await rm(flag, { force: true });
    if ((await run.context.sys.run("systemctl", ["restart", "docker"], { timeoutMs: 5 * 60_000 })).status !== 0) {
        run.record.say("docker did not restart cleanly; journalctl -u docker");
    }
};

const trim = async (run: PruneRun): Promise<void> => {
    if (!run.record.dryRun && (await onWindows(run.context.sys))) {
        for (const line of await trimDisks(run.context.sys)) {
            run.record.say(line);
        }
    }
};

// One step of the pass: what it throws is its own end, never the next step's.
const step = async (run: PruneRun, what: string, work: (run: PruneRun) => Promise<void>): Promise<void> => {
    try {
        await work(run);
    } catch (error) {
        const problem = `${what}: ${errorMessage(error)}`;
        run.problems.push(problem);
        run.record.say(problem);
    }
};

const space = async (run: Pick<PruneRun, "context" | "drive">): Promise<DiskSpace | undefined> => await run.context.sys.diskSpace(run.drive);

const has = (drive: string, disk: DiskSpace | undefined): string =>
    disk === undefined ? `${driveName(drive)} could not be read` : `${driveName(drive)} has ${gb(disk.freeBytes)} GB free of ${gb(disk.totalBytes)} GB`;

const isShort = (disk: DiskSpace | undefined, context: FleetContext): boolean => disk !== undefined && disk.freeBytes < diskLines(disk.totalBytes, context.config).line;

// Docker gave what it could and the drive is still short: the janitor's caps now rather than at its next hour.
const callTheJanitor = async (run: PruneRun): Promise<void> => {
    const last = Date.parse(run.context.status.read().janitor?.at ?? "");
    if (run.record.dryRun || (!Number.isNaN(last) && run.now - last < JANITOR_AGAIN_MS)) {
        return;
    }
    run.record.say(`${has(run.drive, await space(run))}, still short after Docker; running the janitor`);
    await runJanitorPass(run.context, { dryRun: false });
};

const dockerSteps = async (run: PruneRun): Promise<void> => {
    if ((await run.context.sys.run("docker", ["version"], { timeoutMs: DOCKER_VERSION_MS })).status !== 0) {
        run.problems.push("docker is not answering");
        run.record.say("docker is not answering; nothing in it was removed");
        return;
    }
    await step(run, "stopped containers", pruneContainers);
    await step(run, "networks", pruneNetworks);
    await step(run, "volumes", pruneVolumes);
    await step(run, "images", pruneImages);
    await step(run, "build cache", pruneBuildCache);
};

const prunePass = async (run: PruneRun, jobs: number, before: DiskSpace | undefined): Promise<void> => {
    const line = before === undefined ? "" : gb(diskLines(before.totalBytes, run.context.config).line);
    run.record.say(
        `start: ${has(run.drive, before)}${run.short ? `, under the ${line} GB line: taking everything a job can fetch again` : ""}; ${jobs === 0 ? "no job running" : `jobs running: ${jobs}`}`,
    );
    await dockerSteps(run);
    await step(run, "runner tarballs", pruneRunnerTarballs);
    await step(run, "trim", trim);
    if (run.short && isShort(await space(run), run.context)) {
        await step(run, "janitor", callTheJanitor);
        await step(run, "trim", trim);
    }
    await step(run, "docker's pending restart", restartDockerIfAsked);
    for (const clause of run.leftAlone) {
        run.record.say(`left alone: ${clause}`);
    }
};

/** One upkeep pass now; a dry run says what it would remove. Refused where it is switched off. */
export const runPrunePass = async (context: FleetContext, options: PruneOptions): Promise<CiFleetPass> => {
    if (!context.config.prune.run) {
        throw new Error('Docker\'s upkeep is switched off on this computer (`"prune": { "run": false }` in /etc/intentic-ci/fleet.json).');
    }
    const drive = await watchedDrive(context.config.keeper.disk, context.sys);
    const before = await context.sys.diskSpace(drive);
    const jobs = (await readWorkers(context.sys)).size;
    const run: PruneRun = {
        context,
        config: context.config.prune,
        record: newPassRecord(context, "prune", options.dryRun),
        now: context.sys.now(),
        drive,
        jobsRunning: jobs > 0,
        short: isShort(before, context),
        problems: [],
        leftAlone: [],
    };
    await prunePass(run, jobs, before);
    const after = await context.sys.diskSpace(drive);
    // Net, beside whatever the jobs wrote meanwhile: what the drive has more of is the one figure that counts.
    run.record.freedBytes = before === undefined || after === undefined ? 0 : after.freeBytes - before.freeBytes;
    run.record.say(`done: ${has(drive, after)}${isShort(after, context) ? ", still short" : ""}`);
    const pass = finishPass(context, run.record);
    if (!options.dryRun) {
        await context.status.update({ prune: keptPass(pass) });
        await writeDiskReport(context, { drive, space: after, problems: run.problems, leftAlone: run.leftAlone }, options.windowsDir);
    }
    return pass;
};

export const startPrune = (context: FleetContext): Rounds => {
    if (!context.config.prune.run) {
        return { stop: () => undefined, running: () => false };
    }
    return startRounds("prune", context.log, PRUNE_FIRST_MS, () => PRUNE_EVERY_MS, async () => {
        const release = context.busy.hold();
        try {
            await runPrunePass(context, { dryRun: false });
        } finally {
            release();
        }
    });
};
