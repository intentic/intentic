import { watch } from "node:fs";
import { access, constants, lstat } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { keyedLock } from "@intentic/base/async";
import type { DownloadOrigin } from "@intentic/sandbox-contract/schemas/sends";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import {
    type Arrival,
    arrivalPath,
    DOWNLOADS_FOLDER,
    isWorkspaceFolder,
    landDownload,
    type LandingFile,
    moveArrival,
    type MovedArrival,
    onArrivalsMoved,
    type PlacedNow,
    type Placing,
    releaseArrival,
} from "../../workspace/downloads/landing.js";
import { ARRIVED_NOTE, type PcArrival, type PcFiled, readArrived, readFiled, writeFiled } from "./pc-notes.js";

/* THE PC'S OWN DOWNLOADS, FILED WITH THE REST (2026-12-29). On Intentic OS what the person downloads lands in the PC's Downloads,
 * which the sandbox the PC came with sees. One that belongs in a folder of that sandbox's workspace goes there as it lands,
 * by the rules every other arrival goes by (filing.ts), and the browser that brought it shows where (pc-notes.ts). What belongs nowhere
 * stays on the PC. */

// What nobody can have seen lie there for long: past this a file only gets a suggestion, and one from before is left alone.
const FRESH_MS = 10 * 60_000;
/** Enough of them for a try-out to show something. */
const OFFERED_FROM = 5;

const ID = "pc:";
const idOf = ({ name, at }: Pick<PcArrival, "name" | "at">): string => `${ID}${String(at)}/${name}`;
/** Whether what names a file means one in the PC's Downloads, which has no path in the workspace. */
export const isPcFile = (id: string): boolean => id.startsWith(ID);

/** One in the PC's Downloads still. */
export interface PcFile {
    readonly id: string;
    readonly name: string;
    readonly at: number;
    readonly size: number;
    readonly from: DownloadOrigin;
    readonly page?: string | undefined;
    readonly file: string;
    readonly suggested?: string | undefined;
    readonly sure?: true | undefined;
}

export interface PcDeskDeps {
    readonly root: string;
    readonly logger: Pick<Logger, "info" | "warn">;
    /** Where one that just arrived goes. */
    readonly place: (file: LandingFile) => Promise<PlacedNow>;
    /** Somebody put one somewhere. */
    readonly learn: (moved: MovedArrival) => Promise<unknown>;
    readonly said: () => Promise<{ readonly on: boolean; readonly dismissed?: boolean | undefined }>;
}

export interface PcDesk {
    /** The folder is at `dir` from now on, or nowhere. */
    readonly at: (dir: string | undefined) => void;
    /** What the PC downloaded and still has there. */
    readonly files: () => Promise<readonly PcFile[]>;
    readonly suggest: (id: string, placing: Placing) => Promise<void>;
    /** Moves one into the workspace because somebody said so. */
    readonly take: (id: string, folder: string) => Promise<MovedArrival | undefined>;
    /** Looks again: whether files are filed is another. */
    readonly look: () => Promise<void>;
}

const originOf = ({ from }: PcArrival): DownloadOrigin => ({ kind: "web", ...opt("host", from) });

export const createPcDesk = ({ root, logger, place, learn, said }: PcDeskDeps): PcDesk => {
    let dir: string | undefined;
    let unwatch = (): void => undefined;
    const inTurn = keyedLock<"pc">();

    // Its file, where that is a plain one of the folder's and no link somebody left there.
    const lying = async (at: string, arrival: PcArrival): Promise<(PcFile & { readonly since: number }) | undefined> => {
        const file = join(at, arrival.name);
        const info = arrival.name.includes("/") ? undefined : await lstat(file).catch(() => undefined);
        return info?.isFile() === true
            ? { id: idOf(arrival), name: arrival.name, at: arrival.at, size: info.size, from: originOf(arrival), page: arrival.page, file, since: info.ctimeMs }
            : undefined;
    };

    // Into the workspace, by the filing or by somebody; undefined where either end is not there.
    const land = async ({ file, name, at, size, from }: PcFile, folder: string, by: "filing" | "person"): Promise<MovedArrival | undefined> => {
        if (folder !== DOWNLOADS_FOLDER && !(await isWorkspaceFolder(root, folder))) {
            return undefined;
        }
        const path = await landDownload(root, { file, name, at, size, from, into: { folder, by } });
        if (path === undefined) {
            return undefined;
        }
        const before: Arrival = { name, at, size, from };
        return { before, after: { ...before, name: path.slice(path.lastIndexOf("/") + 1), ...(folder === DOWNLOADS_FOLDER ? {} : { folder }) } };
    };

    // What its reader pressed in the browser: into a folder, or back out of the one it is in.
    const pressed = async (at: string, arrival: PcArrival, record: PcFiled, to: string): Promise<PcFiled> => {
        const kept: PcFiled = { name: record.name, at: record.at, to };
        const lies = await lying(at, arrival);
        if (to === DOWNLOADS_FOLDER) {
            const back = record.path === undefined ? undefined : await releaseArrival(root, record.path, join(at, arrival.name));
            if (back === undefined) {
                return { ...record, to };
            }
            const { folder: _folder, filed: _filed, ...after } = back;
            await learn({ before: back, after });
            return kept;
        }
        const moved = lies !== undefined ? await land(lies, to, "person") : record.path === undefined ? undefined : await moveArrival(root, record.path, to);
        if (moved === undefined) {
            return { ...record, to };
        }
        await learn(moved);
        return { ...kept, path: arrivalPath(moved.after) };
    };

    const change = async (id: string, next: (record: PcFiled) => PcFiled): Promise<void> => {
        const at = dir;
        if (at === undefined) {
            return;
        }
        const note = await readFiled(at);
        const files = note.files.some((one) => idOf(one) === id)
            ? note.files.map((one) => (idOf(one) === id ? next(one) : one))
            : (await readArrived(at)).filter((one) => idOf(one) === id).map(({ name, at: began }) => next({ name, at: began })).concat(note.files);
        if (!isDeepStrictEqual(files, note.files)) {
            await writeFiled(at, { ...note, files });
            publishRuntimeChange("downloads");
        }
    };
    const suggested = ({ name, at, to }: PcFiled, { suggested: folder, sure }: Placing): PcFiled => ({
        name,
        at,
        ...opt("to", to),
        ...(folder === undefined ? {} : { suggested: folder, ...opt("sure", sure) }),
    });

    // One that just arrived: where it belongs, where that is clear; one from before anybody asked is only written down.
    const arrived = async (at: string, arrival: PcArrival, on: boolean): Promise<PcFiled> => {
        const record: PcFiled = { name: arrival.name, at: arrival.at };
        const lies = await lying(at, arrival);
        if (!on || lies === undefined || Date.now() - lies.since > FRESH_MS) {
            return record;
        }
        const placed = await place({ file: lies.file, name: lies.name, size: lies.size, from: lies.from, page: lies.page });
        if (placed.late !== undefined) {
            void placed.late.then((late) => inTurn("pc", () => change(lies.id, (one) => (one.path === undefined ? suggested(one, late) : one)))).catch(() => undefined);
        }
        const moved = placed.folder === undefined ? undefined : await land(lies, placed.folder, "filing");
        return moved === undefined ? suggested(record, placed) : { ...record, path: arrivalPath(moved.after) };
    };

    const look = (): Promise<void> =>
        inTurn("pc", async () => {
            const at = dir;
            // A folder that takes no writing keeps its files: they could be copied from it and not moved.
            if (at === undefined || (await access(at, constants.W_OK).then(() => false, () => true))) {
                return;
            }
            const [arrivals, before, { on, dismissed }] = await Promise.all([readArrived(at), readFiled(at), said()]);
            const known = new Map(before.files.map((record) => [idOf(record), record]));
            const files = new Map<string, PcFiled>();
            const presses = arrivals.filter((one) => one.to !== undefined && one.to !== known.get(idOf(one))?.to);
            for (const arrival of [...presses, ...arrivals.filter((one) => !presses.includes(one))]) {
                const id = idOf(arrival);
                const record = known.get(id);
                const next =
                    arrival.to !== undefined && presses.includes(arrival)
                        ? await pressed(at, arrival, record ?? { name: arrival.name, at: arrival.at }, arrival.to)
                        : (record ?? (await arrived(at, arrival, on)));
                files.set(id, next);
            }
            const loose = (await Promise.all(arrivals.map((one) => lying(at, one)))).filter((one) => one !== undefined).length;
            const note = {
                filing: on ? ("on" as const) : dismissed !== true && loose >= OFFERED_FROM ? ("offer" as const) : ("off" as const),
                files: arrivals.flatMap((one) => files.get(idOf(one)) ?? []),
            };
            if (!isDeepStrictEqual(note, before)) {
                await writeFiled(at, note);
                publishRuntimeChange("downloads");
            }
        });
    const lookQuietly = (): void =>
        void look().catch((error: unknown) => logger.warn({ err: error }, "filing: what the PC downloaded could not be looked at"));

    // Moved on inside the workspace, by hand or with the folder it is in.
    onArrivalsMoved((moved) => {
        const to = new Map(moved.map(({ before, after }) => [arrivalPath(before), arrivalPath(after)]));
        void inTurn("pc", async () => {
            const at = dir;
            const note = at === undefined ? undefined : await readFiled(at);
            if (at !== undefined && note?.files.some(({ path }) => path !== undefined && to.has(path)) === true) {
                await writeFiled(at, { ...note, files: note.files.map((one) => (one.path === undefined ? one : { ...one, path: to.get(one.path) ?? one.path })) });
            }
        }).catch(() => undefined);
    });

    const files = async (): Promise<readonly PcFile[]> => {
        const at = dir;
        if (at === undefined) {
            return [];
        }
        const [arrivals, note] = await Promise.all([readArrived(at), readFiled(at)]);
        const known = new Map(note.files.map((record) => [idOf(record), record]));
        return (await Promise.all(arrivals.map((one) => lying(at, one)))).flatMap((one) => {
            if (one === undefined) {
                return [];
            }
            const { since: _since, ...file } = one;
            const { suggested: folder, sure } = known.get(file.id) ?? {};
            return [{ ...file, ...opt("suggested", folder), ...opt("sure", sure) }];
        });
    };

    return {
        at: (next) => {
            unwatch();
            dir = next;
            if (next === undefined) {
                unwatch = () => undefined;
                return;
            }
            try {
                const watcher = watch(next, { persistent: false }, (_event, changed) => {
                    if (changed === ARRIVED_NOTE) {
                        lookQuietly();
                    }
                });
                watcher.on("error", () => watcher.close());
                unwatch = () => watcher.close();
            } catch (error) {
                logger.warn({ err: error }, "filing: what the PC downloads cannot be followed, so it is not filed");
            }
            lookQuietly();
        },
        files,
        look,
        suggest: (id, placing) => inTurn("pc", () => change(id, (one) => suggested(one, placing))),
        take: (id, folder) =>
            inTurn("pc", async () => {
                const one = (await files()).find((file) => file.id === id);
                const moved = one === undefined ? undefined : await land(one, folder, "person");
                if (moved !== undefined) {
                    await change(id, ({ name, at, to }) => ({ name, at, ...opt("to", to), path: arrivalPath(moved.after) }));
                }
                return moved;
            }),
    };
};
