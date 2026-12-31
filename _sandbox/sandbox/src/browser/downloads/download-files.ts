import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { statePath } from "../../state-paths.js";
import { arrivalPath, arrivalsIn, landDownload } from "../../workspace/downloads/landing.js";
import type { DownloadRecord } from "./download-tracker.js";

// Where a profile's downloads are while they arrive: `<dir>/.incoming/<id>`, written by Chromium (it names one by its guid)
// beside the profile, under `.intentic/local/browser/`, which the workspace's file routes never open. Finished, each moves
// into the workspace's downloads (workspace/downloads/landing.ts).

export const downloadsDir = (root: string, profile: string): string => statePath(root, ".intentic/local/browser/", `${profile}.downloads`);

export const incomingDir = (dir: string): string => join(dir, ".incoming");

// The ids Chromium and this daemon mint (a guid, a uuid): nothing else is ever a folder of the downloads dir.
const ID = /^[A-Za-z0-9-]{8,64}$/u;
const isDownloadId = (id: string): boolean => ID.test(id);

// Deletes what Chromium had written of a download that will not finish; one already gone is the outcome asked for.
export const deletePartial = async (dir: string, id: string): Promise<void> => {
    if (isDownloadId(id)) {
        await rm(join(incomingDir(dir), id), { force: true });
    }
};

// Until 2026-12-28 a finished download stayed beside its profile, as `<dir>/<id>/<name>`, and was deleted within the week
// unless the person had saved it. Each still here goes where they all land now, when it was downloaded kept.
export const landKept = async (root: string, profile: string): Promise<void> => {
    const dir = downloadsDir(root, profile);
    // a profile that never downloaded anything has no folder.
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (!entry.isDirectory() || !isDownloadId(entry.name)) {
            continue;
        }
        const folder = join(dir, entry.name);
        for (const name of await readdir(folder)) {
            const file = join(folder, name);
            const info = await stat(file);
            await landDownload(root, { file, name, size: info.size, at: info.mtimeMs, from: { kind: "web" }, download: { id: entry.name, profile, url: "" }, stays: true });
        }
        await rm(folder, { recursive: true, force: true });
    }
};

/** What a profile downloaded that is still where it landed, as records: what a fresh daemon starts the list from. */
export const landedDownloads = async (root: string, profile: string): Promise<DownloadRecord[]> => {
    const matching = (await arrivalsIn(root)).filter((arrival) => arrival.download?.profile === profile);
    const checked = await Promise.all(
        matching.map(async (arrival): Promise<DownloadRecord | undefined> => {
            const { name, size, at, download } = arrival;
            if (download === undefined) {
                return undefined;
            }
            const file = join(root, arrivalPath(arrival));
            // deleted or changed since is the workspace's own business, and no longer this list's.
            const info = await stat(file).catch(() => undefined);
            if (info?.size !== size) {
                return undefined;
            }
            return { id: download.id, profile, name, url: download.url, state: "done", receivedBytes: size, totalBytes: size, startedAt: at, finishedAt: at, file, failure: undefined };
        }),
    );
    return checked.filter((record): record is DownloadRecord => record !== undefined);
};
