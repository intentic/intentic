import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { sizeLabel } from "@intentic/base/format";
import { readTextIfExists, writeFileAtomic } from "@intentic/base/fs";
import type { Log } from "@intentic/local-agent";
import { HOST_RESERVE_FILE, type HostReserve } from "@intentic/sandbox-contract/schemas/host-reserve";
import { type MachineConfig, readMachineConfig } from "../../../environments/machine.js";
import { ciDisk, keptByFleet } from "../../ci-disk/ci-disk.js";
import { fleet } from "../../tools/listing/sandbox-fleet.js";
import { runIcRead } from "../../tools/ic-serve/ic-read.js";
import {
    actDue,
    backText,
    COMPACT_REQUEST_FILE,
    compactRequestOf,
    compactText,
    compactWanted,
    type DiskAnswer,
    type DiskLevel,
    type DriveReading,
    diskAnswer,
    driveReadingOf,
    exhaustedText,
    hostHintDir,
    liftedText,
    liftStep,
    newReserveState,
    rank,
    rejectedText,
    rejectionReason,
    rejectStep,
    type ReserveState,
    reserveBroken,
    reserveFileOf,
    reserveGbOf,
    restoredRejections,
    restoredRunning,
    runnersOf,
    sandboxesOf,
    UNMEASURED_TEXT,
    underText,
    withRestored,
    worse,
} from "./host-reserve-plan.js";
import { type IcRun, lastLine, type Rounds, startRounds } from "../ic-rounds.js";

/* THE HOST'S RESERVE, AND THE ENGINE'S DISK (2026-12-08; the engine's disk since 2026-11-03). The one owner of what
   sandboxes and runners may take of a Windows PC's disk (what CI's jobs leave there is ci-fleet/prune/'s). They write to
   one virtual disk, a VHDX on a Windows drive that the owner, CI's WSL distro and every other program share. omen,
   2026-12-08: docker_data.vhdx took 459 GB of its 952.7 GB C:, two runner sandboxes 294 GB of it, 57.7 GB left, and
   nothing gave the runners a budget, so the CI fleet keeper stopped CI while the runners kept growing. Now:
   - THE RESERVE. The owner keeps a share of the drive free for themselves and CI (`diskReserveGb` in machine.json,
     `intentic-machine updates --reserve`; absent is a tenth of the drive, 50 GiB at least). Every minute, from the cheap
     `ic engine disk --json`, this writes `~/.intentic/host/reserve.json` (next to ic's disk hints, bound read-only into
     every sandbox and runner at /run/intentic/host): the reserve, the room runners may still add, and the runners told
     to take no new work. Each runner admits a job only if its expected growth fits the room
     (_shared/sandbox-contract/src/schemas/host-reserve.ts).
   - WHEN THE DRIVE FALLS UNDER IT anyway (an estimate was wrong, or the owner or CI wrote more): ic clears what is
     nobody's data (`--relieve --relieve-level critical`: the build cache and dangling images; never a volume) and trims
     the engine's disk so a sparse VHDX hands the freed blocks back (`--trim`), every ACT_AGAIN_MS while it stays under.
     Where the CI fleet service keeps the drive the clearing is that service's, and this only trims. Still under after
     that: the heaviest runner by ic's kept measurement is rejected, then the next after a settle window. A rejected runner
     takes no new work and gives back what it can; its parent stops placing work there. A rejection lifts once the drive has kept the reserve plus a margin free for half an hour, the
     last one first. Rejections outlive a restart: they are read back from the last file. Only runners are ever
     rejected, never the owner's own sandboxes. A VHDX that is not sparse and holds a lot it does not use is put on
     wsl-maintenance.ps1's compaction list (`~/.intentic/host/compact-requested`): that scheduled task is the one owner
     of compaction, in its quiet hours with no CI job running. The CI fleet keeper (ci-fleet/keeper/disk-hold.ts) is the
     last resort under this, its floor at half the reserve.
   - THE ENGINE'S OWN DISK (2026-11-03: one sandbox's 462 GB of Rust build output filled rog's, and an unrelated Postgres
     of the owner's PANICked on ENOSPC). Where the virtual disk itself runs short, not the drive, ic's level of it
     (`diskLevel`): on each level crossed upwards, and again every RELIEVE_AGAIN_MS at critical or full, ic clears what
     is nobody's data for that level (at full the ballast too), and one line names what takes the space and whose it is.
     Docker sizes volumes in minutes, so it names ic's last measurement and a fresh one runs behind. Back to ok is said once.
   - WHOSE TURN IT IS TO CLEAN (2026-12-22): the file carries every sandbox's size there (diskShareOf in the contract).
   The `updates --disk` switch turns ic's clearing off for both; the reserve, its rejections and the words stay.
   Linux and macOS hosts are not covered yet: nothing binds the host's folder into their sandboxes. */

const FIRST_MS = 2 * 60_000;
const EVERY_MS = 60_000;
// An engine that is not this PC's, not running, or an ic that cannot read it: asked again now and then, not every minute.
const IDLE_EVERY_MS = 10 * 60_000;
// While the engine's own disk stands at critical or full, what builds and pulls leave behind is cleared this often.
export const RELIEVE_AGAIN_MS = 15 * 60_000;
// A measurement of what takes the space older than this is measured again, and is not young enough to name unsaid.
export const CONSUMERS_STALE_MS = 6 * 60 * 60_000;
// A measurement that failed is tried again after this long: thirty minutes of it every hour would keep a short disk busy.
export const MEASURE_RETRY_MS = 3 * 60 * 60_000;
// Each sandbox cleans by its share of the engine's disk (2026-12-22, diskShareOf), which needs the sizes while there is
// still room to clean in: with less than this left they are measured about once a day, a failed try after half of one.
const SHARES_BELOW = 0.25;
export const SHARES_STALE_MS = 24 * 60 * 60_000;
const SHARES_RETRY_MS = 12 * 60 * 60_000;
// An ic that refused the reserve's flags (older than 2026-12-08) is asked without them for this long.
const OLD_IC_MS = 60 * 60_000;
// The cheap reading answers in a second; a WSL that hangs must not hold the round.
const READ_DEADLINE_MS = 2 * 60_000;
// Up to three prunes, each bounded by ic at ten minutes, and a trim.
const ACT_DEADLINE_MS = 40 * 60_000;
// ic bounds Docker's sizing at thirty minutes.
const MEASURE_DEADLINE_MS = 35 * 60_000;
// How many consumers a line names.
const NAMED = 3;
// What clap exits with when it refuses the command line, before ic has run anything.
const CLAP_USAGE_EXIT = 2;

const diskReadArgs = (): string[] => ["engine", "disk", "--json"];

// The reading with ic's kept measurement, which costs no Docker call: the first round's, so the file names the runners.
const diskKeptArgs = (): string[] => [...diskReadArgs(), "--consumers", "--kept"];

interface ActAsk {
    readonly relieve: boolean;
    // Clear as at least this level, whatever ic's own lines call the drive: the reserve's, which may sit above them.
    readonly relieveLevel: DiskLevel | undefined;
    readonly trim: boolean;
}

// One act in one ic run: clear, trim, answer with the kept measurement. An old ic is asked without the flags it refuses.
const diskActArgs = (ask: ActAsk, oldIc = false): string[] => [
    ...diskReadArgs(),
    ...(ask.relieve ? ["--relieve", ...(ask.relieveLevel === undefined || oldIc ? [] : ["--relieve-level", ask.relieveLevel])] : []),
    ...(ask.trim && !oldIc ? ["--trim"] : []),
    "--consumers",
    "--kept",
];

const diskMeasureArgs = (): string[] => [...diskReadArgs(), "--consumers", "--max-age", String(CONSUMERS_STALE_MS / 60_000)];

// A measured answer's space, or undefined for one that says nothing measurable.
interface Space {
    // The engine's own disk's level: ic's `diskLevel`, or from an ic before it, its `level`.
    readonly level: DiskLevel;
    readonly totalBytes: number;
    readonly availableBytes: number;
}

const spaceOf = (answer: DiskAnswer | undefined): Space | undefined => {
    const level = answer?.diskLevel ?? answer?.level;
    if (answer?.state !== "measured" || level === undefined) {
        return undefined;
    }
    const totalBytes = answer.diskTotalBytes ?? answer.totalBytes;
    const availableBytes = answer.diskAvailableBytes ?? answer.availableBytes;
    return totalBytes === undefined || availableBytes === undefined ? undefined : { level, totalBytes, availableBytes };
};

const leftText = (available: number, total: number): string =>
    `${sizeLabel(available)} of ${sizeLabel(total)} left to write (${Math.floor((available * 100) / Math.max(total, 1))}%)`;

const ageText = (ms: number): string => (ms < 2 * 60 * 60_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${Math.round(ms / (60 * 60_000))} h`);

// The biggest few, each with its size. Pure.
const consumersText = (consumers: readonly { readonly what: string; readonly bytes: number }[]): string =>
    consumers
        .slice(0, NAMED)
        .map((consumer) => `${consumer.what} ${sizeLabel(consumer.bytes)}`)
        .join(", ");

// What an act did, as the rest of a sentence: what went, what would not, and the trim. Pure.
const actText = (after: DiskAnswer): string => {
    const cleared = after.relieved.filter((step) => step.bytes > 0);
    const went = cleared.length === 0 ? "" : ` Cleared ${cleared.map((step) => `${step.what} ${sizeLabel(step.bytes)}`).join(", ")}.`;
    const stuck = after.failed.length === 0 ? "" : ` Could not clear ${after.failed.map((step) => `${step.what} (${step.reason})`).join(", ")}.`;
    const trim = after.trim === undefined || after.trim.ok ? "" : ` Could not trim the engine's disk (${after.trim.reason ?? "no reason given"}).`;
    return `${went}${stuck}${trim}`;
};

// The one line the engine's own disk crossing a level is told in. Pure.
const tellLine = ({
    read,
    after,
    relieving,
    reliefOn,
    now,
}: {
    readonly read: Space;
    readonly after: DiskAnswer | undefined;
    readonly relieving: boolean;
    readonly reliefOn: boolean;
    readonly now: number;
}): string => {
    const head = `engine disk: ${read.level} — ${leftText(read.availableBytes, read.totalBytes)}.`;
    const relief = relieving && after !== undefined ? actText(after) : "";
    const off = reliefOn ? "" : " Clearing is off here (intentic-machine updates --disk on).";
    const consumers = after?.consumers ?? [];
    const named =
        consumers.length > 0 && after?.consumersAt !== undefined
            ? ` Biggest: ${consumersText(consumers)} (measured ${ageText(now - after.consumersAt)} ago).`
            : " What takes the space is being measured.";
    return `${head}${relief}${off}${named}`;
};

const backLine = (read: Space): string => `engine disk: back to ok — ${leftText(read.availableBytes, read.totalBytes)}.`;

// What the round remembers between rounds. The engine's disk's part is in memory: an agent restart during a stretch says
// its level once more. The reserve's rejections are read back from the file.
export interface HostReserveState {
    // The worst level of the engine's own disk told since it last had room; "ok" means the next crossing is told.
    told: DiskLevel;
    // The worst level cleared at in this stretch, and when it was last cleared.
    relieved: DiskLevel;
    relievedAt: number;
    // When ic's kept measurement of what takes the space was made, as last heard; when one was last tried.
    consumersAt: number | undefined;
    measureTriedAt: number;
    // The biggest consumers by the last measurement heard, for the reserve's word when nothing is left to reject.
    consumers: readonly { readonly what: string; readonly bytes: number }[];
    // A line went out with no measurement young enough: the next one is said when it lands.
    owed: boolean;
    measuring: Promise<void> | undefined;
    // The last sentence of a round that could not read, said once.
    unwatched: string | undefined;
    // An unreadable engine disk is said once until a later read succeeds.
    unreadableTold: boolean;
    // The sandboxes and runners running here, as last listed.
    running: readonly string[];
    // The first good read asks for the kept measurement too; the previous file's rejections and roster are read back once.
    keptRead: boolean;
    restored: boolean;
    // ic refused the reserve's flags: asked without them until then.
    oldIcUntil: number;
    // A file write that failed is said once until one succeeds.
    writeFailed: boolean;
    reserve: ReserveState;
}

export const newHostReserveState = (): HostReserveState => ({
    told: "ok",
    relieved: "ok",
    relievedAt: Number.NEGATIVE_INFINITY,
    consumersAt: undefined,
    measureTriedAt: Number.NEGATIVE_INFINITY,
    consumers: [],
    owed: false,
    measuring: undefined,
    unwatched: undefined,
    unreadableTold: false,
    running: [],
    keptRead: false,
    restored: false,
    oldIcUntil: Number.NEGATIVE_INFINITY,
    writeFailed: false,
    reserve: newReserveState(),
});

// Whether to clear the engine's own disk now: a level worse than any cleared at this stretch, or critical or worse and
// the last clearing old. Pure.
export const reliefDue = (state: HostReserveState, level: DiskLevel, now: number): boolean =>
    level !== "ok" && (rank(level) > rank(state.relieved) || (rank(level) >= rank("critical") && now - state.relievedAt >= RELIEVE_AGAIN_MS));

// What asks for the sizes: something is short (the engine's disk, or the drive under the reserve, whose rejections choose
// by it), or the disk is filling and its sandboxes' shares are asked about; undefined while neither is.
type MeasureFor = "short" | "shares" | undefined;
const measureFor = (read: Space, broken: boolean): MeasureFor => {
    const filling = read.totalBytes > 0 && read.availableBytes / read.totalBytes < SHARES_BELOW;
    return read.level !== "ok" || broken ? "short" : filling ? "shares" : undefined;
};

const MEASURE_WAITS = {
    short: { stale: CONSUMERS_STALE_MS, retry: MEASURE_RETRY_MS },
    shares: { stale: SHARES_STALE_MS, retry: SHARES_RETRY_MS },
} as const;

// Whether to measure what takes the space in the background: something asks for it, none running, the kept one old or
// unknown, and no attempt within the retry. Pure.
export const measureDue = (state: HostReserveState, why: MeasureFor, now: number): boolean =>
    why !== undefined &&
    state.measuring === undefined &&
    now - state.measureTriedAt >= MEASURE_WAITS[why].retry &&
    (state.consumersAt === undefined || now - state.consumersAt > MEASURE_WAITS[why].stale);

export interface HostReserveDeps {
    readonly run: (args: readonly string[], deadlineMs: number) => Promise<IcRun>;
    // machine.json, read every round: a config that does not read throws, and the round is skipped.
    readonly config: () => Promise<MachineConfig>;
    readonly readReserve: () => Promise<string | undefined>;
    readonly running: () => Promise<readonly string[]>;
    readonly writeReserve: (file: HostReserve) => Promise<void>;
    readonly requestCompaction: (text: string) => Promise<void>;
    // Whether a request made is still waiting: a compaction takes it away, and may leave the drive short again.
    readonly compactionRequested: () => Promise<boolean>;
    // Whether this computer's CI fleet service is keeping the drive now (device/ci-disk/ci-disk.ts).
    readonly fleetKeeps: () => boolean;
    readonly log: Log;
    readonly now: () => number;
}

// A run that throws (no ic at all) answers like one that failed.
const ran = async (deps: HostReserveDeps, args: readonly string[], deadlineMs: number): Promise<IcRun> => {
    try {
        return await deps.run(args, deadlineMs);
    } catch (error) {
        return { code: 1, output: errorMessage(error) };
    }
};

const sayOnce = (state: HostReserveState, log: Log, sentence: string): void => {
    if (state.unwatched !== sentence) {
        state.unwatched = sentence;
        log(sentence);
    }
};

// What an answer carrying ic's kept measurement says about who takes the space.
const learn = (state: HostReserveState, answer: DiskAnswer | undefined): void => {
    if (answer?.consumersAt === undefined) {
        return;
    }
    state.consumersAt = answer.consumersAt;
    state.consumers = answer.consumers ?? [];
    state.reserve.runners = runnersOf(answer);
    state.reserve.sandboxes = sandboxesOf(answer);
    state.reserve.measuredAt = answer.consumersAt;
};

const measure = async (state: HostReserveState, deps: HostReserveDeps): Promise<void> => {
    const run = await ran(deps, diskMeasureArgs(), MEASURE_DEADLINE_MS);
    const answer = diskAnswer(run.output);
    learn(state, answer);
    if (!state.owed || state.told === "ok") {
        return;
    }
    state.owed = false;
    const consumers = answer?.consumers ?? [];
    deps.log(
        consumers.length > 0
            ? `engine disk: what takes the space: ${consumersText(consumers)}.`
            : `engine disk: what takes the space could not be measured — ${answer?.consumersUnread ?? lastLine(run.output) ?? "no answer"}`,
    );
};

const BROKEN_ENGINE_DISK = /(?:EIO|failed 5|getpwnam\(root\) failed 5|I\/O error|E_FAIL|can't open blockdev)/i;

const unreadableLine = (reason: string, answer: DiskAnswer | undefined): string => {
    const drive = answer?.host?.drive;
    const driveHint = drive === undefined ? "Free space on the Windows drive under the engine's disk if it is short" : `Free space on Windows drive ${drive} if it is short`;
    return `engine disk: the engine's disk cannot be read — ${reason}. The Windows drive under it may have filled and left WSL with a broken attachment. ${driveHint}, then run ic engine restart --wsl (it restarts Docker Desktop too).`;
};

const unreadableReason = (run: IcRun, answer: DiskAnswer | undefined): string | undefined => {
    const reason = answer?.reason ?? lastLine(run.output) ?? answer?.state ?? "no output";
    return answer?.state === "unreadable" || BROKEN_ENGINE_DISK.test(`${reason}\n${run.output}`) ? reason : undefined;
};

// A round whose reading measured nothing: said once, and asked again later. The reserve's file is left to go stale, which
// tells every runner here to fall back to its own reading.
const unmeasured = (state: HostReserveState, deps: HostReserveDeps, run: IcRun, answer: DiskAnswer | undefined): number => {
    const reason = unreadableReason(run, answer);
    if (reason !== undefined) {
        if (!state.unreadableTold) {
            state.unreadableTold = true;
            deps.log(unreadableLine(reason, answer));
        }
        return IDLE_EVERY_MS;
    }
    sayOnce(
        state,
        deps.log,
        answer === undefined
            ? `engine disk: ic could not read the engine's disk — ${lastLine(run.output) ?? "no output"}`
            : `engine disk: not watched — ${answer.reason ?? answer.state}`,
    );
    return IDLE_EVERY_MS;
};

// One act in one ic run; an ic from before the reserve's flags refuses them with clap's usage exit, and is asked again
// without them (and so for OLD_IC_MS).
const act = async (state: HostReserveState, deps: HostReserveDeps, ask: ActAsk): Promise<DiskAnswer | undefined> => {
    const oldIc = deps.now() < state.oldIcUntil;
    const run = await ran(deps, diskActArgs(ask, oldIc), ACT_DEADLINE_MS);
    const answer = diskAnswer(run.output);
    if (answer !== undefined || oldIc || run.code !== CLAP_USAGE_EXIT || (ask.relieveLevel === undefined && !ask.trim)) {
        return answer;
    }
    state.oldIcUntil = deps.now() + OLD_IC_MS;
    return diskAnswer((await ran(deps, diskActArgs(ask, true), ACT_DEADLINE_MS)).output);
};

// The engine's own disk has room: back to ok is said once, and the next crossing is told and cleared again.
const settle = (state: HostReserveState, log: Log, read: Space): void => {
    if (state.told !== "ok") {
        log(backLine(read));
    }
    state.told = "ok";
    state.relieved = "ok";
    state.owed = false;
};

// The engine's own disk after an act, told as due.
const tellEngineDisk = (state: HostReserveState, deps: HostReserveDeps, read: Space, after: DiskAnswer | undefined, relieving: boolean, reliefOn: boolean): void => {
    if (rank(read.level) > rank(state.told)) {
        state.told = read.level;
        state.owed = after?.consumersAt === undefined || deps.now() - after.consumersAt > CONSUMERS_STALE_MS;
        deps.log(tellLine({ read, after, relieving, reliefOn, now: deps.now() }));
        return;
    }
    const relief = relieving && after !== undefined ? actText(after) : "";
    if (relief !== "") {
        deps.log(`engine disk: still ${read.level} —${relief}`);
    }
};

// The drive crossing its reserve either way: under is said with what the act did (keepReserve), back over at once.
const crossing = (reserve: ReserveState, deps: HostReserveDeps, drive: DriveReading): string | undefined => {
    const broken = reserveBroken(drive);
    const was = reserve.broken;
    reserve.broken = broken;
    if (broken && !was) {
        return `${underText(drive)}.`;
    }
    if (!broken && was) {
        deps.log(`host reserve: ${backText(drive, reserve)}`);
        reserve.exhaustedTold = false;
        reserve.unmeasuredTold = false;
        reserve.compactAsked = false;
    }
    return undefined;
};

// After an act while under the reserve: the heaviest runner not rejected yet is rejected when the settle window allows,
// and having nobody left, or nothing measured to choose by, is said once a stretch.
const rejectAfterAct = (state: HostReserveState, drive: DriveReading, now: number): string | undefined => {
    const reserve = state.reserve;
    const step = rejectStep(reserve, drive, now);
    switch (step.kind) {
        case "reject":
            reserve.rejected = [...reserve.rejected, { slug: step.runner.slug, since: now, reason: rejectionReason(drive, step.runner) }];
            reserve.rejectedAt = now;
            return rejectedText(step.runner);
        case "exhausted":
            if (reserve.exhaustedTold) {
                return undefined;
            }
            reserve.exhaustedTold = true;
            return exhaustedText(drive, consumersText(state.consumers));
        case "unmeasured":
            if (reserve.unmeasuredTold) {
                return undefined;
            }
            reserve.unmeasuredTold = true;
            return UNMEASURED_TEXT;
        case "settling":
        case "none":
            return undefined;
    }
};

// wsl-maintenance.ps1's compaction asked for while one is wanted and no request waits, and said once a stretch.
const askCompaction = async (reserve: ReserveState, deps: HostReserveDeps, drive: DriveReading, engine: string | undefined): Promise<string | undefined> => {
    if (!compactWanted(drive) || (reserve.compactAsked && (await deps.compactionRequested()))) {
        return undefined;
    }
    const told = reserve.compactAsked;
    reserve.compactAsked = true;
    try {
        await deps.requestCompaction(compactRequestOf(drive, deps.now()));
        return told ? undefined : compactText(drive, engine);
    } catch (error) {
        return told ? undefined : `Could not ask for a compaction of the engine's disk (${errorMessage(error)}).`;
    }
};

// The lift clock, and one rejection lifted when it has run.
const liftOne = (reserve: ReserveState, deps: HostReserveDeps, drive: DriveReading): void => {
    const lift = liftStep(reserve, drive, deps.now());
    reserve.roomySince = lift.roomySince;
    const lifted = lift.lift;
    if (lifted !== undefined) {
        reserve.rejected = reserve.rejected.filter((rejection) => rejection !== lifted);
        deps.log(`host reserve: ${liftedText(drive, lifted)}`);
    }
};

const writeFor = async (state: HostReserveState, deps: HostReserveDeps, drive: DriveReading): Promise<void> => {
    try {
        const at = deps.now();
        // The last roster heard when this one fails: an empty one would tell every runner here that it has no room.
        state.running = await deps.running().catch((error: Error) => {
            deps.log(`host reserve: cannot list runners (${errorMessage(error)}). The room is shared among the ones listed last.`);
            return state.running;
        });
        await deps.writeReserve(reserveFileOf(drive, state.reserve, at, state.running));
        state.writeFailed = false;
    } catch (error) {
        if (!state.writeFailed) {
            state.writeFailed = true;
            deps.log(`host reserve: could not write ${HOST_RESERVE_FILE} (${errorMessage(error)}); the runners here fall back to their own reading of the disk`);
        }
    }
};

// What one round of the reserve saw and did: the drive after any act, and the act's answer when there was one.
interface ReserveTurn {
    readonly drive: DriveReading;
    readonly acted: boolean;
    readonly after: DiskAnswer | undefined;
}

// The reserve after this round's reading and act: told in one line, rejected, lifted, and written.
const keepReserve = async (state: HostReserveState, deps: HostReserveDeps, turn: ReserveTurn, engine: string | undefined): Promise<void> => {
    const { drive, acted, after } = turn;
    const said = [
        crossing(state.reserve, deps, drive),
        after === undefined ? undefined : actText(after).trim(),
        acted ? rejectAfterAct(state, drive, deps.now()) : undefined,
        await askCompaction(state.reserve, deps, drive, engine),
    ].filter((part) => part !== undefined && part !== "");
    if (said.length > 0) {
        deps.log(`host reserve: ${said.join(" ")}`);
    }
    liftOne(state.reserve, deps, drive);
    await writeFor(state, deps, drive);
};

// The round's first read: the previous file's rejections and roster back once, and the kept measurement asked for until one good
// read has carried it.
const firstRead = async (state: HostReserveState, deps: HostReserveDeps): Promise<{ readonly run: IcRun; readonly answer: DiskAnswer | undefined }> => {
    if (!state.restored) {
        state.restored = true;
        const previous = await deps.readReserve();
        state.reserve = withRestored(state.reserve, restoredRejections(previous));
        state.running = restoredRunning(previous);
    }
    const run = await ran(deps, state.keptRead ? diskReadArgs() : diskKeptArgs(), READ_DEADLINE_MS);
    return { run, answer: diskAnswer(run.output) };
};

// What is due of the engine's own disk and of the reserve, in one ic run: cleared, trimmed and told.
const actAsDue = async (state: HostReserveState, deps: HostReserveDeps, read: Space, config: MachineConfig, drive: DriveReading | undefined): Promise<ReserveTurn | undefined> => {
    const now = deps.now();
    const tell = rank(read.level) > rank(state.told);
    const engineDue = reliefDue(state, read.level, now);
    const reserveDue = drive !== undefined && actDue(state.reserve, drive, now);
    if (!tell && !engineDue && !reserveDue) {
        return drive === undefined ? undefined : { drive, acted: false, after: undefined };
    }
    const reliefOn = config.engineDiskRelief !== false;
    // Where the CI fleet service keeps the drive its passes clear more, and two cleaners break each other's pulls.
    const relieve = (engineDue || (reserveDue && !deps.fleetKeeps())) && reliefOn;
    const after = await act(state, deps, { relieve, relieveLevel: reserveDue ? "critical" : undefined, trim: reserveDue });
    learn(state, after);
    if (relieve && engineDue) {
        state.relieved = worse(state.relieved, read.level);
        state.relievedAt = deps.now();
    }
    if (tell || engineDue) {
        tellEngineDisk(state, deps, read, after, relieve, reliefOn);
    }
    if (drive === undefined) {
        return undefined;
    }
    if (reserveDue) {
        state.reserve.actedAt = deps.now();
    }
    return { drive: driveReadingOf(after, reserveGbOf(config)) ?? drive, acted: reserveDue, after: reserveDue ? after : undefined };
};

// One look: the engine's own disk cleared and told as due, the reserve kept and written, and what takes the space measured
// in the background when that is old. Answers how long until the next look.
export const hostReserveRound = async (state: HostReserveState, deps: HostReserveDeps): Promise<number> => {
    const { run, answer } = await firstRead(state, deps);
    const read = spaceOf(answer);
    if (read === undefined) {
        return unmeasured(state, deps, run, answer);
    }
    state.keptRead = true;
    state.unwatched = undefined;
    state.unreadableTold = false;
    learn(state, answer);
    state.reserve.diskTotalBytes = read.totalBytes;
    if (read.level === "ok") {
        settle(state, deps.log, read);
    }
    const config = await deps.config();
    const turn = await actAsDue(state, deps, read, config, driveReadingOf(answer, reserveGbOf(config)));
    if (turn !== undefined) {
        await keepReserve(state, deps, turn, answer?.engine);
    }
    if (measureDue(state, measureFor(read, state.reserve.broken), deps.now())) {
        state.measureTriedAt = deps.now();
        state.measuring = measure(state, deps).finally(() => {
            state.measuring = undefined;
        });
    }
    return EVERY_MS;
};

const writeReserveFile = async (file: HostReserve): Promise<void> => {
    await mkdir(hostHintDir(), { recursive: true });
    await writeFileAtomic(join(hostHintDir(), HOST_RESERVE_FILE), `${JSON.stringify(file)}\n`);
};

// The Windows side's keeper (resident.ts starts it there alone: one engine and one drive per PC, and one keeper of them).
export const startHostReserve = (log: Log): Rounds => {
    const state = newHostReserveState();
    const deps: HostReserveDeps = {
        // The minute's read is asked of the resident ic when there is one (ic-serve.ts serves `engine disk --json`
        // alone); an act or a measurement is its own run.
        run: async (args, deadlineMs) => await runIcRead(args, deadlineMs),
        config: readMachineConfig,
        readReserve: async () => await readTextIfExists(join(hostHintDir(), HOST_RESERVE_FILE)),
        running: async () => (await fleet({ current: false })).filter((box) => box.running).map((box) => box.slug),
        writeReserve: writeReserveFile,
        requestCompaction: async (text) => {
            await mkdir(hostHintDir(), { recursive: true });
            await writeFile(join(hostHintDir(), COMPACT_REQUEST_FILE), text);
        },
        compactionRequested: async () => (await readTextIfExists(join(hostHintDir(), COMPACT_REQUEST_FILE))) !== undefined,
        fleetKeeps: () => keptByFleet(ciDisk(log)),
        log,
        now: Date.now,
    };
    let next = EVERY_MS;
    return startRounds("host reserve", log, FIRST_MS, () => next, async () => {
        next = IDLE_EVERY_MS;
        next = await hostReserveRound(state, deps);
    });
};
