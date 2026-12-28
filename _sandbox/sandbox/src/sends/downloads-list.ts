import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { DOWNLOADS_LISTED, type DownloadedFile } from "@intentic/sandbox-contract/schemas/sends";
import type { BrowserDownload } from "@intentic/sandbox-contract/schemas/browser-tools";
import { opt } from "../opt.js";
import type { ContactRow } from "../s2s/contacts/contacts-store.js";
import type { ThreadRecord } from "../s2s/messages/threads-store.js";
import { type Arriving, type Arrival, arrivalsIn, DOWNLOADS_FOLDER } from "../workspace/downloads/landing.js";

// EVERYTHING THAT ARRIVED HERE, as one list: the files at the top of `downloads/`, with where each came from where that was
// written down; what is on its way; and what contacts sent, which stays in its message until somebody wants it, since a
// contact chose the bytes and the workspace is what agents read.

const startOf = (state: DownloadedFile["state"]): number => (state === "arriving" ? 1 : 0);
const newestFirst = (a: DownloadedFile, b: DownloadedFile): number => startOf(b.state) - startOf(a.state) || b.at - a.at;

interface LandedFiles {
    readonly files: readonly DownloadedFile[];
    // Which messages' files are among them, as `<message>/<name>`.
    readonly copied: ReadonlySet<string>;
}

/** The files in `downloads/`, one level, its own hidden files left out. */
export const landedFiles = async (root: string): Promise<LandedFiles> => {
    const copied = new Set<string>();
    const folder = join(root, DOWNLOADS_FOLDER);
    const entries = (await readdir(folder, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    const arrivals = new Map((await arrivalsIn(root)).map((arrival) => [arrival.name, arrival]));
    const files = await Promise.all(
        entries
            .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
            .map(async ({ name }): Promise<DownloadedFile | undefined> => {
                const info = await stat(join(folder, name)).catch(undefinedIfMissing);
                if (info === undefined) {
                    return undefined;
                }
                const known = arrivals.get(name);
                // another file put there under that name since is not the one that arrived.
                const arrival: Arrival | undefined = known?.size === info.size ? known : undefined;
                if (arrival?.message !== undefined) {
                    copied.add(`${arrival.message.id}/${arrival.message.name}`);
                }
                const path = `${DOWNLOADS_FOLDER}/${name}`;
                return {
                    id: path,
                    name,
                    at: Math.floor(arrival?.at ?? info.mtimeMs),
                    state: "here",
                    size: info.size,
                    path,
                    ...opt("from", arrival?.from),
                };
            }),
    );
    return { files: files.filter((file) => file !== undefined), copied };
};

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
