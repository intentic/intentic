import { rm } from "node:fs/promises";
import { errorMessage } from "@intentic/base/errors";
import { readTextIfExists, writeFileAtomic } from "@intentic/base/fs";
import type { FleetContext } from "../context.js";
import { GIB, gb } from "../janitor/janitor-fs.js";
import type { DiskSpace, FleetSys } from "../sys.js";
import type { KeeperDiskConfig } from "./keeper-config.js";

/* THE HOST DRIVE'S FLOOR (2026-12-05). omen's C: (952.7 GB) reached 0 bytes free; Docker Desktop died and every runner
   with it. Its runners live in a WSL distro whose own disk is a 1 TB virtual one kept ON C:, so the janitor read "752.3 GB
   free on /" all day while C: went from 70 GB to nothing, and the runners kept taking jobs until it was full. The keeper
   now reads the drive the runners' work lands on every round: C: through its drvfs mount inside WSL, `/` on a native
   host (`keeper.disk.path` names another). Under the floor (5% of the drive, never under 25 GiB) the hold stands: an idle
   runner that is up is stopped so it takes no new job, a busy one is stopped once its job ends, and the keeper starts
   none. It lifts at twice the floor free, so a few GB freed do not start the fleet into the same wall. While it stands,
   DISK_HOLD_FLAG carries it across a restart of the service (a self-update) and to setup-wsl-fleet.ps1's reconciler,
   which starts runner units while the service is down. A drive that cannot be read holds nothing new and lifts nothing.
   THE LAST RESORT, UNDER THE HOST'S RESERVE (2026-12-08). The hold used to be the only answer to a short C:, so CI, the
   one thing the owner wants guaranteed, was what got evicted while the runner sandboxes on the same Docker kept growing.
   The machine agent on the Windows host now keeps a reserve free for the owner and CI (`diskReserveGb`, by default 10%
   of the drive and never under 50 GiB, @intentic/sandbox-contract/schemas/host-reserve) and rejects runner sandboxes,
   heaviest first, when C: falls under it (_devices/machine/README.md). The floor's defaults are half that reserve and
   the hold lifts at the reserve itself (keeper-config.ts), so it fires only once the owner or CI ate the reserve
   themselves. Long before it, under 15% free, the Docker upkeep takes everything a job can fetch again and the owner is
   told when that is not enough (prune/, 2026-12-22): that day on omen this floor was the first anybody heard. */

// The Windows drive inside WSL, and where WSL says it runs: its interop entry, which a systemd service sees as well as a
// shell does (`WSLInterop-late` where systemd-binfmt cleared WSL's first registration).
const WSL_DRIVE = "/mnt/c";
const BINFMT_DIR = "/proc/sys/fs/binfmt_misc";

export const insideWsl = (binfmt: readonly string[] | undefined, distroEnv: string | undefined): boolean =>
    (distroEnv ?? "").trim() !== "" || (binfmt ?? []).some((name) => name.startsWith("WSLInterop"));

/** The filesystem the hold watches: the one the settings name, else C: inside WSL and `/` on a native host. */
export const watchedDrive = async (config: KeeperDiskConfig, sys: Pick<FleetSys, "list">, distroEnv: string | undefined = process.env["WSL_DISTRO_NAME"]): Promise<string> =>
    config.path ?? (insideWsl(await sys.list(BINFMT_DIR), distroEnv) ? WSL_DRIVE : "/");

// The drive as the person knows it: `/mnt/c` is C:.
export const driveName = (path: string): string => {
    const letter = /^\/mnt\/([a-z])\/?$/iu.exec(path)?.[1];
    return letter === undefined ? path : `${letter.toUpperCase()}:`;
};

export interface DiskBounds {
    // Under this much free the hold begins.
    readonly floor: number;
    // At this much free it lifts.
    readonly release: number;
}

/** The floor, and the free space the hold waits for before it lifts. Neither may pass half of what is left above the
 *  other, so a small drive still has a floor under its size and a release it can reach. */
export const diskBounds = (totalBytes: number, config: KeeperDiskConfig): DiskBounds => {
    const floor = Math.min(Math.max((totalBytes * config.floorPercent) / 100, config.floorMinGb * GIB), totalBytes / 2);
    return { floor, release: Math.min(floor * config.releaseFactor, (floor + totalBytes) / 2) };
};

export type DiskStep = "hold" | "held" | "release" | "clear";

/** What a round does about the drive, pure over its reading and whether the hold stands. */
export const diskStep = (reading: DiskSpace | undefined, held: boolean, config: KeeperDiskConfig): DiskStep => {
    if (!config.enabled) {
        return held ? "release" : "clear";
    }
    if (reading === undefined || reading.totalBytes <= 0) {
        return held ? "held" : "clear";
    }
    const { floor, release } = diskBounds(reading.totalBytes, config);
    if (!held) {
        return reading.freeBytes < floor ? "hold" : "clear";
    }
    return reading.freeBytes >= release ? "release" : "held";
};

export interface DiskHoldState {
    readonly flag: string;
    // Whether the hold stands; undefined until the first round has read the flag.
    held: boolean | undefined;
    drive: string | undefined;
    // The last line said to the log about the drive itself, so a standing one is said once.
    said: string | undefined;
}

export const newDiskHoldState = (flag: string): DiskHoldState => ({ flag, held: undefined, drive: undefined, said: undefined });

/** What one round found of the drive, for the runners' verdicts and the round's lines. */
export interface DiskRound {
    // The drive's name while the hold stands, else undefined.
    readonly holding: string | undefined;
    readonly began: boolean;
    // The drive's standing line for the pass, or undefined while it has room.
    readonly line: string | undefined;
    // The drive's clause for the hold's summary: "C: has 31.0 GB free of 952.7 GB, under the 47.6 GB floor".
    readonly under: string;
    // "until 95.3 GB are free", or as much as an unread drive allows.
    readonly until: string;
}

const where = (path: string): string => (driveName(path) === path ? path : `${driveName(path)} (${path})`);

const sayDisk = (context: FleetContext, state: DiskHoldState, line: string): void => {
    if (state.said !== line) {
        state.said = line;
        context.log(`keeper: ${line}`);
    }
};

// The flag's write and removal: a failure is said, never the round's end, since the hold itself is this service's.
const setFlag = async (context: FleetContext, state: DiskHoldState, text: string | undefined): Promise<void> => {
    try {
        await (text === undefined ? rm(state.flag, { force: true }) : writeFileAtomic(state.flag, text, 0o644));
    } catch (error) {
        context.log(`keeper: could not ${text === undefined ? "remove" : "write"} ${state.flag} (${errorMessage(error)}), which setup-wsl-fleet.ps1's reconciler reads while this service is down`);
    }
};

const NOT_HOLDING = { holding: undefined, began: false, line: undefined, under: "", until: "" } as const satisfies DiskRound;

/** One round's look at the drive: the hold taken, kept or lifted, its flag with it, and a lift said. */
export const diskRound = async (context: FleetContext, state: DiskHoldState): Promise<DiskRound> => {
    const config = context.config.keeper.disk;
    state.held ??= (await readTextIfExists(state.flag)) !== undefined;
    if (!config.enabled) {
        if (state.held) {
            state.held = false;
            await setFlag(context, state, undefined);
            context.log("keeper: the disk hold is switched off (keeper.disk.enabled in fleet.json): runners started again");
        }
        return NOT_HOLDING;
    }
    const drive = (state.drive ??= await watchedDrive(config, context.sys));
    const name = driveName(drive);
    const reading = await context.sys.diskSpace(drive);
    const step = diskStep(reading, state.held, config);
    if (reading === undefined || reading.totalBytes <= 0) {
        const line = state.held
            ? `could not read the free space on ${where(drive)}; the hold stands until it reads again`
            : `could not read the free space on ${where(drive)}, so the drive holds no runner down`;
        sayDisk(context, state, line);
        return state.held ? { holding: name, began: false, line, under: `${name} could not be read this round`, until: "until it reads again" } : { ...NOT_HOLDING, line };
    }
    state.said = undefined;
    const bounds = diskBounds(reading.totalBytes, config);
    const has = `${name} has ${gb(reading.freeBytes)} GB free of ${gb(reading.totalBytes)} GB`;
    const under = reading.freeBytes < bounds.floor ? `${has}, under the ${gb(bounds.floor)} GB floor` : `${has}, back over the ${gb(bounds.floor)} GB floor but short of what the hold lifts at`;
    const until = `until ${gb(bounds.release)} GB are free`;
    const holding: DiskRound = { holding: name, began: step === "hold", line: `${under}: the keeper starts no runner ${until}`, under, until };
    switch (step) {
        case "clear":
            return NOT_HOLDING;
        case "release":
            state.held = false;
            await setFlag(context, state, undefined);
            context.log(`keeper: ${name} back to ${gb(reading.freeBytes)} GB free of ${gb(reading.totalBytes)} GB (the hold lifts at ${gb(bounds.release)} GB): runners started again`);
            return NOT_HOLDING;
        case "hold":
            state.held = true;
            await setFlag(context, state, `${under}: the CI fleet keeper holds the runners down ${until} (since ${new Date(context.sys.now()).toISOString()})\n`);
            return holding;
        case "held":
            return holding;
    }
};

// What a held round did to the runners, for its one summary line.
export interface HoldActs {
    readonly stopped: string[];
    readonly busy: string[];
    readonly down: string[];
}

const listed = (names: readonly string[]): string => names.join(", ");

/** The hold's line for the log, said when it begins and when a round changes what it holds. */
export const holdSummary = (disk: DiskRound, acts: HoldActs): string => {
    const parts = [
        acts.stopped.length === 0 ? undefined : `${listed(acts.stopped)} stopped so ${acts.stopped.length === 1 ? "it takes" : "they take"} no new job`,
        acts.busy.length === 0 ? undefined : `busy: ${listed(acts.busy)}, stopped when ${acts.busy.length === 1 ? "its job ends" : "each one's job ends"}`,
        acts.down.length === 0 ? undefined : `already stopped: ${listed(acts.down)}`,
    ].filter((part) => part !== undefined);
    return `${disk.under}: ${parts.length === 0 ? "no runner to stop" : parts.join("; ")}; none is started ${disk.until}`;
};

// The runners' standing lines while the hold stands, shared by the verdicts and the round that stopped them.
export const diskLeftStopped = (name: string, drive: string): string => `${name} is left stopped while ${drive} is low on free space`;
export const diskBusy = (name: string, drive: string): string => `${name} is running a job; it is stopped when the job ends, while ${drive} is low on free space`;
