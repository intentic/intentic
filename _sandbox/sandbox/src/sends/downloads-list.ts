import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { DOWNLOADS_LISTED, type DownloadedFile } from "@intentic/sandbox-contract/schemas/sends";
import type { BrowserDownload } from "@intentic/sandbox-contract/schemas/browser-tools";
import { opt } from "../opt.js";
import type { ContactRow } from "../s2s/contacts/contacts-store.js";
import type { ThreadRecord } from "../s2s/messages/threads-store.js";
import { type Arriving, type Arrival, arrivalPath, arrivalsIn, DOWNLOADS_FOLDER, isArrivalNow } from "../workspace/downloads/landing.js";

// EVERYTHING THAT ARRIVED HERE, as one list: the files at the top of `downloads/`, with where each came from where that was
// written down; those filed or moved from there into another folder, while they are in it; what is on its way; and what contacts sent, which stays in its message until somebody wants it, since a
// contact chose the bytes and the workspace is what agents read.

const startOf = (state: DownloadedFile["state"]): number => (state === "arriving" ? 1 : 0);
const newestFirst = (a: DownloadedFile, b: DownloadedFile): number => startOf(b.state) - startOf(a.state) || b.at - a.at;

type PcListed = Pick<DownloadedFile, "id" | "name" | "at" | "size" | "from" | "suggested" | "sure">;

interface LandedFiles {
    readonly files: readonly DownloadedFile[];
    // Which messages' files are among them, as `<message>/<name>`.
    readonly copied: ReadonlySet<string>;
}

// One file where it is now, with what is known of its arrival.
const landedAt = async (root: string, path: string, known: Arrival | undefined): Promise<{ readonly file: DownloadedFile; readonly arrival?: Arrival | undefined } | undefined> => {
    const info = await stat(join(root, path)).catch(undefinedIfMissing);
    if (info?.isFile() !== true) {
        return undefined;
    }
    const arrival = known !== undefined && isArrivalNow(known, info.size) ? known : undefined;
    return {
        arrival,
        file: {
            id: path,
            name: basename(path),
            at: Math.floor(arrival?.at ?? info.mtimeMs),
            state: "here",
            size: info.size,
            path,
            ...opt("from", arrival?.from),
            ...opt("folder", arrival?.folder),
            ...opt("original", arrival?.original?.name),
            ...opt("suggested", arrival?.suggested),
            ...opt("sure", arrival?.sure),
        },
    };
};

/** The files in `downloads/`, one level, its own hidden files left out, and those that went from there into another folder. */
export const landedFiles = async (root: string): Promise<LandedFiles> => {
    const entries = (await readdir(join(root, DOWNLOADS_FOLDER), { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    const arrivals = new Map((await arrivalsIn(root)).map((arrival) => [arrivalPath(arrival), arrival]));
    const paths = new Set([
        ...entries.filter((entry) => entry.isFile() && !entry.name.startsWith(".")).map(({ name }) => `${DOWNLOADS_FOLDER}/${name}`),
        ...[...arrivals].flatMap(([path, { folder }]) => (folder === undefined ? [] : [path])),
    ]);
    const landed = (await Promise.all([...paths].map((path) => landedAt(root, path, arrivals.get(path))))).filter((one) => one !== undefined);
    return {
        files: landed.map(({ file }) => file),
        copied: new Set(landed.flatMap(({ arrival }) => (arrival?.message === undefined ? [] : [`${arrival.message.id}/${arrival.message.name}`]))),
    };
};

/** One in the Downloads of the PC this sandbox came with: named, and in no folder of the workspace. */
export const pcFile = ({ id, name, at, size, from, suggested, sure }: PcListed): DownloadedFile => ({
    id,
    name,
    at,
    state: "here",
    size,
    from,
    onPc: true,
    ...opt("suggested", suggested),
    ...opt("sure", sure),
});

/** What the sandbox's browser is still fetching, and what it could not. */
export const fetchedFiles = (downloads: readonly BrowserDownload[], failures: ReadonlyMap<string, string>): DownloadedFile[] =>
    downloads
        .filter(({ state }) => state === "progress" || state === "failed")
        .map(({ id, name, url, state, receivedBytes, totalBytes, startedAt }) => ({
            id: `browser:${id}`,
            name,
            at: startedAt,
            state: state === "progress" ? "arriving" : "failed",
            ...opt("size", totalBytes),
            received: receivedBytes,
            from: { kind: "web", ...opt("host", URL.canParse(url) ? new URL(url).host || undefined : undefined) },
            ...opt("error", failures.get(id)),
        }));

export const arrivingFiles = (files: readonly Arriving[]): DownloadedFile[] =>
    files.map(({ id, name, at, size, received, from }) => ({ id: `sent:${id}`, name, at, state: "arriving", ...opt("size", size), received, from }));

/** The files of messages contacts sent, but for those a copy of which is in `downloads/` already. */
export const messageFiles = (
    threads: readonly ThreadRecord[],
    rows: ReadonlyMap<string, ContactRow>,
    copied: ReadonlySet<string>,
): DownloadedFile[] => {
    return threads.flatMap((thread) => {
        const row = rows.get(thread.contact);
        const from = {
            kind: "contact" as const,
            contact: thread.contact,
            name: row?.name ?? row?.document.name ?? thread.legacy?.sandboxName ?? thread.contact,
        };
        return thread.messages
            .filter((message) => message.direction === "in")
            .flatMap((message) =>
                message.attachments
                    .filter(({ name }) => !copied.has(`${message.id}/${name}`))
                    .map(({ name, size }): DownloadedFile => ({
                        id: `message:${message.id}/${name}`,
                        name,
                        at: message.receivedAt ?? message.sentAt,
                        state: "here",
                        size,
                        from,
                        message: message.id,
                    })),
            );
    });
};

export const listed = (files: readonly DownloadedFile[]): DownloadedFile[] => files.toSorted(newestFirst).slice(0, DOWNLOADS_LISTED);
