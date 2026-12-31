import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { BrowserContext, CDPSession } from "playwright";
import { opt } from "../../opt.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { leavesRoom } from "../../store/disk-room.js";
import { arrivalComing, arrivalPath, landDownload, NAME_TAKEN, onArrivalsMoved, safeFileName } from "../../workspace/downloads/landing.js";
import { deletePartial, downloadsDir, incomingDir, landedDownloads, landKept } from "./download-files.js";
import { createDownloadTracker, type DownloadRecord, LISTED_DOWNLOADS, wireDownload } from "./download-tracker.js";
import type { BrowserDownload } from "@intentic/sandbox-contract/schemas/browser-tools";

// The downloads of the person's own window (own-browser.ts), into the workspace's downloads folder
// (workspace/downloads/landing.ts) rather than wherever Chromium's default would put them, with no dialog: Chromium's save
// dialog opens on the sandbox's disk, in a picture the person can barely work. Each is listed with its window
// (window-summary.ts) and with everything else that arrived here (sends/downloads.routes.ts). Any browser this daemon
// starts itself can be armed the same way, keyed by its profile.
//
// An agent's window is left alone: @playwright/mcp set that browser's download behaviour for its own `download` events,
// and the agent's own tools read the file where Playwright put it. Taking the behaviour over would leave them waiting
// on a file that never arrives.

const listeners = new Set<(profile: string) => void>();
const tracker = createDownloadTracker((profile) => {
    publishRuntimeChange("downloads");
    for (const listener of listeners) {
        listener(profile);
    }
});

/** Hears which profile's downloads changed: a window of that profile has a new list to show. */
export const onDownloadsChanged = (listener: (profile: string) => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

interface ProfileDownloads {
    readonly root: string;
    readonly dir: string;
    // Each running browser's own DevTools session on the profile, what a cancel is said on.
    readonly sessions: Set<CDPSession>;
    // Ids this daemon asked to stop, so Chromium's `canceled` reads as the person's doing rather than a failure.
    readonly stopping: Set<string>;
}

const profiles = new Map<string, ProfileDownloads>();

/** A profile's recent downloads as its windows show them, newest first; undefined for one whose downloads are not kept here. */
export const profileDownloads = (profile: string): BrowserDownload[] | undefined =>
    profiles.has(profile) ? tracker.list(profile).slice(0, LISTED_DOWNLOADS).map(wireDownload) : undefined;

/** Every kept download, every profile's, newest first. */
export const allDownloads = (): BrowserDownload[] => tracker.list().map(wireDownload);

/** One download as the daemon holds it. */
export const findDownload = (id: string): DownloadRecord | undefined => tracker.get(id);

/** Every download still arriving, and every one that did not, every profile's: what no file in the workspace stands for. */
export const unlandedDownloads = (): DownloadRecord[] => tracker.list().filter((record) => record.state !== "done");

// The profile's folder, opened once per daemon: what an earlier one downloaded is listed again, and what it left
// half-written, which nothing will finish, goes.
const openProfile = async (root: string, profile: string): Promise<ProfileDownloads> => {
    const known = profiles.get(profile);
    if (known !== undefined) {
        return known;
    }
    const dir = downloadsDir(root, profile);
    const held: ProfileDownloads = { root, dir, sessions: new Set(), stopping: new Set() };
    profiles.set(profile, held);
    await rm(incomingDir(dir), { recursive: true, force: true });
    await mkdir(incomingDir(dir), { recursive: true });
    await landKept(root, profile);
    for (const record of await landedDownloads(root, profile)) {
        tracker.add(record);
    }
    return held;
};

// Chromium's progress event, in the words this list uses.
interface ProgressEvent {
    readonly guid: string;
    readonly totalBytes: number;
    readonly receivedBytes: number;
    readonly state: "inProgress" | "completed" | "canceled";
}

const hostOf = (url: string): string | undefined => (URL.canParse(url) ? new URL(url).host || undefined : undefined);

// A file filed or moved since is still the download it was, wherever it is now.
onArrivalsMoved((moved) => {
    for (const { after } of moved) {
        const root = profiles.get(after.download?.profile ?? "")?.root;
        if (root !== undefined && after.download !== undefined) {
            tracker.update(after.download.id, (entry) => {
                entry.file = join(root, arrivalPath(after));
                entry.name = after.name;
                entry.receivedBytes = after.size;
                entry.totalBytes = after.size;
            });
        }
    }
});

// `made` is a file this daemon made for the person (a printed page, a recording), which is no download to file.
type Landed = Pick<DownloadRecord, "id" | "profile" | "name" | "url" | "page"> & { readonly made?: true };
const land = async (held: ProfileDownloads, record: Landed, file: string): Promise<{ readonly file: string; readonly name: string; readonly size: number }> => {
    const { size } = await stat(file);
    const host = hostOf(record.url);
    const path = await landDownload(held.root, {
        file,
        name: record.name,
        size,
        from: { kind: "web", ...(host === undefined ? {} : { host }) },
        download: { id: record.id, profile: record.profile, url: record.url, ...opt("page", record.page) },
        stays: record.made === true,
    });
    if (path === undefined) {
        throw new Error(NAME_TAKEN);
    }
    const landedFile = join(held.root, path);
    return { file: landedFile, name: basename(path), size: (await stat(landedFile)).size };
};

const failed = (id: string, failure?: string): void => {
    tracker.update(id, (entry) => {
        entry.state = "failed";
        entry.failure ??= failure;
        entry.finishedAt = Date.now();
    });
};

const landed = async (held: ProfileDownloads, record: DownloadRecord): Promise<void> => {
    try {
        const { file, name, size } = await land(held, record, join(incomingDir(held.dir), record.id));
        tracker.update(record.id, (entry) => {
            entry.file = file;
            entry.name = name;
            entry.state = "done";
            entry.finishedAt = Date.now();
            entry.receivedBytes = size;
            entry.totalBytes = size;
        });
    } catch (error) {
        failed(record.id, error instanceof Error && error.message === NAME_TAKEN ? NAME_TAKEN : undefined);
        await deletePartial(held.dir, record.id);
    }
};

const stop = async (held: ProfileDownloads, id: string): Promise<void> => {
    for (const session of held.sessions) {
        // a browser closing under the stop fails the download by itself.
        await session.send("Browser.cancelDownload", { guid: id }).catch(() => undefined);
    }
};

// Looked at again every this many bytes: a file whose length nobody said can fill the disk as well as one that said it.
const ROOM_EVERY_BYTES = 256 * 1024 ** 2;
const roomLooked = new Map<string, number>();
const keepRoom = async (held: ProfileDownloads, record: DownloadRecord): Promise<void> => {
    const step = Math.floor(record.receivedBytes / ROOM_EVERY_BYTES);
    if (roomLooked.get(record.id) === step) {
        return;
    }
    roomLooked.set(record.id, step);
    if (!(await leavesRoom(held.dir, Math.max(0, (record.totalBytes ?? 0) - record.receivedBytes)))) {
        // Not the person's stop, so it reads as failed, with why.
        record.failure = "There is not enough free disk space in this sandbox.";
        await stop(held, record.id);
    }
};

const onProgress = (held: ProfileDownloads, event: ProgressEvent): void => {
    const record = tracker.get(event.guid);
    if (record === undefined || record.state !== "progress") {
        return;
    }
    if (event.state !== "inProgress") {
        roomLooked.delete(record.id);
    }
    if (event.state === "completed") {
        record.receivedBytes = event.receivedBytes;
        void landed(held, record);
        return;
    }
    if (event.state === "canceled") {
        if (held.stopping.delete(record.id)) {
            tracker.update(record.id, (entry) => {
                entry.state = "canceled";
                entry.finishedAt = Date.now();
            });
        } else {
            failed(record.id);
        }
        void deletePartial(held.dir, record.id);
        return;
    }
    tracker.update(record.id, (entry) => {
        entry.receivedBytes = event.receivedBytes;
        entry.totalBytes = event.totalBytes > 0 ? event.totalBytes : undefined;
    });
    void keepRoom(held, record);
};

// The title of the page a download was started from: the tab whose main frame asked for it (a tab's target and its main frame
// share an id), or the one that opened a tab for the file alone. A frame inside a page is not told apart, and says none.
const titleOfPage = async (session: CDPSession, frameId: string): Promise<string | undefined> => {
    // a browser closing under the ask fails the download by itself.
    const targets = (await session.send("Target.getTargets").catch(() => undefined))?.targetInfos ?? [];
    const tab = targets.find(({ targetId }) => targetId === frameId);
    const isNamed = (title: string, url: string): boolean => title !== "" && title !== url && !url.endsWith(title);
    const from = [tab, targets.find(({ targetId }) => targetId === tab?.openerId)].find((one) => one !== undefined && isNamed(one.title, one.url));
    return from?.title.slice(0, PAGE_TITLE_CHARS);
};
const PAGE_TITLE_CHARS = 200;

/**
 * Downloads `context`'s browser (one this daemon started, on `profile`) into the workspace's downloads and lists them; answers
 * once Chromium has been told. Ends with the browser: a download still arriving then is one that failed.
 */
export const armDownloads = async (input: { readonly context: BrowserContext; readonly profile: string; readonly root: string }): Promise<void> => {
    const browser = input.context.browser();
    if (browser === null) {
        return;
    }
    const held = await openProfile(input.root, input.profile);
    const session = await browser.newBrowserCDPSession();
    held.sessions.add(session);
    session.on("Browser.downloadWillBegin", (event: { guid: string; url: string; suggestedFilename: string; frameId: string }) => {
        arrivalComing();
        tracker.add({
            id: event.guid,
            profile: input.profile,
            name: safeFileName(event.suggestedFilename),
            url: event.url,
            state: "progress",
            receivedBytes: 0,
            totalBytes: undefined,
            startedAt: Date.now(),
            finishedAt: undefined,
            file: undefined,
            failure: undefined,
        });
        void titleOfPage(session, event.frameId).then((title) => {
            const record = tracker.get(event.guid);
            if (record !== undefined) {
                record.page = title;
            }
        });
    });
    session.on("Browser.downloadProgress", (event: ProgressEvent) => onProgress(held, event));
    browser.once("disconnected", () => {
        held.sessions.delete(session);
        if (held.sessions.size > 0) {
            return;
        }
        for (const record of tracker.list(input.profile)) {
            if (record.state === "progress") {
                failed(record.id, "The browser was closed before it finished.");
                void deletePartial(held.dir, record.id);
            }
        }
    });
    // allowAndName: Chromium saves each file under its guid without asking, and says so as it goes (eventsEnabled).
    await session.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: incomingDir(held.dir), eventsEnabled: true });
};

/** Stops a download still arriving; one already finished is left as it is. */
export const cancelDownload = async (id: string): Promise<void> => {
    const record = tracker.get(id);
    const held = record === undefined ? undefined : profiles.get(record.profile);
    if (record === undefined || held === undefined || record.state !== "progress") {
        return;
    }
    held.stopping.add(id);
    await stop(held, id);
};

/** Stops it if it is arriving and takes it off the list; a finished one's file goes to `discard`, the workspace's trash. */
export const removeDownload = async (id: string, discard: (file: string) => Promise<void>): Promise<void> => {
    const record = tracker.get(id);
    const held = record === undefined ? undefined : profiles.get(record.profile);
    if (record === undefined || held === undefined) {
        return;
    }
    if (record.state === "progress") {
        await cancelDownload(id);
    }
    tracker.remove(id);
    if (record.file !== undefined) {
        await discard(record.file);
    } else {
        await deletePartial(held.dir, id);
    }
};

/** A file the daemon made for the person (a printed page), listed as a finished download of the profile. */
interface FinishedDownload {
    readonly root: string;
    readonly profile: string;
    readonly name: string;
    readonly url: string;
}

// Lists a file the daemon made itself as a finished download of `profile`; `place` puts it at the path it is given.
const listFinished = async (input: FinishedDownload, place: (file: string) => Promise<void>): Promise<DownloadRecord> => {
    const held = await openProfile(input.root, input.profile);
    const id = randomUUID();
    const making = join(incomingDir(held.dir), id);
    await place(making);
    const { file, name, size } = await land(held, { ...input, id, name: safeFileName(input.name), made: true }, making);
    const now = Date.now();
    const record: DownloadRecord = {
        id,
        profile: input.profile,
        name,
        url: input.url,
        state: "done",
        receivedBytes: size,
        totalBytes: size,
        startedAt: now,
        finishedAt: now,
        file,
        failure: undefined,
    };
    tracker.add(record);
    return record;
};

export const addFinishedDownload = (input: FinishedDownload & { readonly bytes: Uint8Array }): Promise<DownloadRecord> =>
    listFinished(input, async (file) => writeFile(file, input.bytes));

// The same for a file already on disk (a window's recording, which castd wrote as it went): moved in, never read.
export const addFinishedDownloadFile = (input: FinishedDownload & { readonly from: string; readonly move: (from: string, to: string) => Promise<void> }): Promise<DownloadRecord> =>
    listFinished(input, async (file) => input.move(input.from, file));

/** Every profile's downloads from before they landed in the workspace, moved there; for a list read before any browser is open. */
export const landEveryKept = async (root: string): Promise<void> => {
    const folder = dirname(downloadsDir(root, "_own"));
    for (const entry of await readdir(folder).catch(() => [])) {
        if (entry.endsWith(".downloads")) {
            await landKept(root, entry.slice(0, -".downloads".length));
        }
    }
};
