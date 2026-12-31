import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@intentic/base/fs";
import type { Logger } from "pino";
import { z } from "zod";
import { readJsonMarker } from "../../store/plain-files/json-marker.js";
import { processIdentity } from "@intentic/base/proc-stat";
import { clearDeadLocks, fillHomes } from "./fill-homes.js";
import { appHomesDir, HOME_FOLDERS, type HomeFolder } from "./home-folders.js";
import { type PlacedHomes, placeHomes, type PlacePorts } from "./place-homes.js";
import { takeOverKept } from "./workspace-homes.js";

/* APPS KEEP THEIR SETTINGS AND SIGN-INS (2026-12-27). Until then the home folders apps write to were the container's own,
 * so every update signed Discord out: the snapshots of them (app-state.ts) outlived it, and nothing put them back. Now the
 * folders are on the history volume. Two steps at each start of the container's own daemon: `place` before anything is
 * started that could write there, a few milliseconds, and `ready` beside the rest of the boot, waited for by a boot step,
 * so no app opens before its folder is whole and nothing the first paint needs waits for a copy.
 *
 * A container that started on an older build keeps its folders as they are until it is replaced: its apps have them open,
 * and what they write reaches the volume through the newest snapshot then. */

export interface AppHomes {
    // Settles once every folder holds what it should; rejects where that failed, and the folders are used as they stand.
    readonly ready: Promise<void>;
}

// In the container's own layer, so it is gone with the container: which folders this container gave to the volume, whether
// the volume has taken in what the image bakes in them, and the run of the container whose locks were cleared.
const MARKER = ".intentic-homes.json";
const MarkerSchema = z.object({ folders: z.array(z.string()), filled: z.boolean(), run: z.string().optional() });
type Marker = z.infer<typeof MarkerSchema>;

// One run of the container: the kernel's boot and when the container's first process started in it.
const containerRun = async (): Promise<string | undefined> => {
    const first = processIdentity(1);
    try {
        return first === undefined ? undefined : `${(await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim()}:${first.startTimeTicks}`;
    } catch {
        // a kernel that names no boot: every start then reads as a new run, and only clears locks once more.
        return undefined;
    }
};

export interface AppHomesInput {
    readonly historyRoot: string;
    readonly home: string;
    // Where an earlier build kept single app folders (workspace-homes.ts); absent where the sandbox has no workspace yet.
    readonly keptInWorkspace?: string;
    // No daemon has run in this container before.
    readonly newContainer: boolean;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly folders?: readonly HomeFolder[];
    readonly ports?: PlacePorts;
    readonly run?: string | undefined;
}

const logPlaced = (logger: AppHomesInput["logger"], placed: PlacedHomes & { readonly refused?: string }, ms: number): void =>
    logger.info(
        { how: placed.how, ms: Math.round(ms), ...(placed.refused === undefined ? {} : { refused: placed.refused }) },
        placed.how === "mounted"
            ? "app homes: the apps' folders are mounted from the history volume"
            : "app homes: this container may not mount, so the apps' folders are links to the history volume",
    );

const placeAndFill = async ({
    historyRoot,
    home,
    keptInWorkspace: kept,
    newContainer,
    logger,
    folders = HOME_FOLDERS,
    ports,
    run: known,
}: AppHomesInput): Promise<AppHomes> => {
    const run = known ?? (await containerRun());
    const at = join(home, MARKER);
    const write = async (marker: Marker): Promise<void> => await writeFileAtomic(at, JSON.stringify(marker), 0o600);
    // Said before anything is moved: a start cut short in a new container is taken up again by the next one.
    if (newContainer) {
        await write({ folders: folders.map(({ id }) => id), filled: false });
    }
    const marker = await readJsonMarker(at, MarkerSchema);
    if (marker === undefined) {
        logger.info("app homes: this container ran an older build, so its apps' folders move to the history volume when it is replaced");
        return { ready: Promise.resolve() };
    }
    const given = folders.filter(({ id }) => marker.folders.includes(id));
    const volume = appHomesDir(historyRoot);
    const started = performance.now();
    const placed = await placeHomes({ home, volume, folders: given }, ports);
    const newRun = run === undefined || marker.run !== run;
    if (newRun) {
        logPlaced(logger, placed, performance.now() - started);
    }
    const settle = async (): Promise<void> => {
        if (!marker.filled) {
            await fillHomes({ historyRoot, folders: given, containers: placed.containers, now: Date.now(), logger });
        }
        // Only in a new run of the container, where no app has a folder open.
        const takeOver = !newRun || kept === undefined ? Promise.resolve() : takeOverKept({ historyRoot, kept, folders: given, logger });
        const failed = await takeOver.then(
            () => undefined,
            (error: unknown) => ({ error }),
        );
        if (newRun) {
            const cleared = await clearDeadLocks(volume, given);
            if (cleared.length > 0) {
                logger.info({ locks: cleared }, "app homes: locks of apps that ended with the last container cleared");
            }
        }
        await write({ ...marker, filled: true, ...(run === undefined ? {} : { run }) });
        if (failed !== undefined) {
            throw failed.error;
        }
    };
    return { ready: settle() };
};

/** Settles once the folders are in place, or could not be put there, which `ready` then says. Never rejects. */
export const startAppHomes = async (input: AppHomesInput): Promise<AppHomes> => {
    const homes = await placeAndFill(input).catch((error: unknown): AppHomes => ({ ready: Promise.reject(error) }));
    // The boot step waits for it and says a failure; until it does, one is nobody's.
    homes.ready.catch(() => undefined);
    return homes;
};
