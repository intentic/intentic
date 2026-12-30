import { spawnSync } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { download, type DownloadOptions, DownloadRefused } from "@intentic/base/download";
import { errorMessage } from "@intentic/base/errors";
import { keptBySystem, SYSTEM_KEYRING } from "@intentic/keyring";
import { livePidRecord, WINDOWS_LAUNCH_STUB } from "@intentic/local-agent";
import { binDir, upgradeLockPath } from "./config.js";

// The release channel and how a binary from it lands on disk: every install, upgrade and version probe reads this file.

export const exe = process.platform === "win32" ? ".exe" : "";

export const osToken = (): "linux" | "darwin" | "windows" => {
    if (process.platform === "linux" || process.platform === "darwin") {
        return process.platform;
    }
    if (process.platform === "win32") {
        return "windows";
    }
    throw new Error(`auto-download isn't supported on ${process.platform}: install mutagen and cloudflared manually, then re-run.`);
};

export const archToken = (): "amd64" | "arm64" => {
    if (process.arch === "x64") {
        return "amd64";
    }
    if (process.arch === "arm64") {
        return "arm64";
    }
    throw new Error(`unsupported CPU arch ${process.arch}: install mutagen and cloudflared manually, then re-run.`);
};

export const agentPath = join(binDir, `intentic-machine${exe}`);
export const launcherPath = join(binDir, WINDOWS_LAUNCH_STUB);

const RELEASES = "https://github.com/intentic/intentic/releases";

// Always a tag: every environment of one machine must land on the same bytes, and only a tag names them.
export const releaseAssetUrl = (version: string, name: string): string => `${RELEASES}/download/v${version}/${name}`;
// The asset names as the release attaches them, which are also the names its SHA256SUMS lists them by.
export const agentAssetName = (): string => `intentic-machine-${osToken()}-${archToken()}${exe}`;
export const launcherAssetName = (): string => `intentic-launch-windows-${archToken()}.exe`;
export const agentAssetUrl = (version: string): string => releaseAssetUrl(version, agentAssetName());
export const launcherAssetUrl = (version: string): string => releaseAssetUrl(version, launcherAssetName());

// intentic-keyring, the vault beside this agent (keyring/), and intentic-askpass, the same binary under a second name (a
// hard link). They live in this bin/ but are this agent's to install, never to update: nothing in an upgrade, a sweep or
// a rollback touches them, and the keyring moves to a new release only through `intentic-machine keyring upgrade`,
// which the running keyring asks a person about first.
//
// On Intentic OS it is the system's own program instead, there from the start and updated with the system.
export const keyringPath = keptBySystem() ? SYSTEM_KEYRING : join(binDir, `intentic-keyring${exe}`);
export const askpassPath = join(binDir, `intentic-askpass${exe}`);
export const keyringAssetName = (): string => `intentic-keyring-${osToken()}-${archToken()}${exe}`;

// `releases/latest` redirects to `…/tag/vX.Y.Z`; the API answers the same but is rate-limited per IP.
export const publishedVersion = async (timeoutMs = 20_000): Promise<string | undefined> => {
    try {
        const response = await fetch(`${RELEASES}/latest`, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
        return /\/tag\/v(\d+\.\d+\.\d+)$/.exec(response.url)?.[1];
    } catch {
        return undefined;
    }
};

// A cold ~90 MB binary on a busy laptop still prints one line well inside this; a wedged one has no version.
const PROBE_TIMEOUT_MS = 30_000;

// The bare release a working agent prints; undefined for a file that won't run, fails, or answers anything else.
export const versionOf = (binary: string): string | undefined => {
    const result = spawnSync(binary, ["version"], { encoding: "utf8", timeout: PROBE_TIMEOUT_MS, windowsHide: true });
    return result.error === undefined && result.status === 0 ? /^\d+\.\d+\.\d+$/.exec(result.stdout.trim())?.[0] : undefined;
};

/**
 * A release binary into `dest`: by the `.gz` copy each release publishes beside it (gzip -9, under half the bytes: 42 of
 * the agent's 92 MB) where there is one, else by the binary itself, which a release from before the copies answers
 * with. The copy downloads to `<dest>.gz`, resumable under `resume` like the binary, and is unpacked into `dest` once
 * whole; `onProgress` counts the bytes that cross. Whatever verifies `dest` afterwards checks the binary's own sum.
 */
export const downloadAsset = async (url: string, dest: string, options: DownloadOptions = {}): Promise<void> => {
    const packed = `${dest}.gz`;
    try {
        await download(`${url}.gz`, packed, options);
    } catch (error) {
        // No copy at that name: a release from before they were published.
        if (!(error instanceof DownloadRefused && error.status === 404)) {
            throw error;
        }
        await rm(packed, { force: true });
        await download(url, dest, options);
        return;
    }
    try {
        await pipeline(createReadStream(packed), createGunzip(), createWriteStream(dest));
    } finally {
        // A copy that does not unpack is no better resumed: the next attempt starts it over.
        await rm(packed, { force: true });
    }
};

// Every binary replacement is renames, since Windows renames a running executable but never overwrites it; no source moves nothing.
export const renameIfPresent = async (from: string, to: string): Promise<void> => {
    await rename(from, to).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") {
            throw error;
        }
    });
};

// Where a binary still running is moved out of a name that is needed: by `vacate`, and by a rollback setting the
// current binary aside (agent-trial.ts). The stamp keeps two such files apart: the one set aside last time may still
// be running too.
export const asideOf = (path: string, now: number): string => `${path}.old-${now}`;

const removeFile = async (path: string): Promise<void> => await rm(path, { force: true });

// `path` cleared for a rename to land on. Windows neither deletes nor replaces a file a process still runs from, but it
// does rename one, so such a file is moved aside (asideOf) and bin/'s sweep removes it once nothing runs from it.
// `remove` is the delete, replaceable only for a test.
// ANY REFUSED DELETE IS TRIED AS A MOVE, not only the errno that refusal is supposed to have. Which errno a held image
// comes back as is the runtime's mapping, not Windows' answer: measured on rog (2026-11-09) with the compiled agent's
// Bun 1.4.4, `rm(path, { force: true })` on a running .exe throws EFAULT where `unlink` of the same file throws EPERM.
// A list of EPERM/EBUSY/EACCES let that EFAULT through as a hard failure, so with the keyring's launcher still running
// from `.previous`, every update from 1.387.0 on rolled back for a week, and the agent kept syncing a Rust `target/`
// the newer ignores leave out. A file that cannot be deleted for any other reason cannot be renamed either, so the
// move's own refusal is what is thrown then, with the delete's beside it.
export const vacate = async (path: string, remove: (path: string) => Promise<void> = removeFile): Promise<void> => {
    try {
        await remove(path);
    } catch (refused) {
        try {
            await rename(path, asideOf(path, Date.now()));
        } catch (stuck) {
            throw new Error(`${errorMessage(stuck)} (deleting it first: ${errorMessage(refused)})`, { cause: stuck });
        }
    }
};

// What a finished swap or an extracted tarball leaves in bin/. Versioned part files stay: the next attempt resumes them.
// So does `.previous`: it is what undoes an update whose agent keeps crashing, and only that agent's trial drops it
// (agent-trial.ts), once it has run for ten minutes. A binary moved aside while still running (asideOf), a `.previous`
// among them, is no longer anything's way back, so it goes. Each pattern names its program, so the keyring's files
// (`intentic-keyring*`, `intentic-askpass*`, its own `.previous` among them) never match: they are `keyring upgrade`'s.
const LEFTOVER = [
    /^intentic-machine(?:\.exe)?\.old$/,
    /^intentic-launch\.exe\.(?:old|tmp(?:\.gz)?)$/,
    /^intentic-(?:machine(?:\.exe)?|launch\.exe)(?:\.previous)?\.old-\d+$/,
    /^mutagen(?:\.exe)?\.old$/,
    /^mutagen\.tar\.gz$/,
];

export const isLeftover = (name: string): boolean => LEFTOVER.some((pattern) => pattern.test(name));

// Only between upgrades: a part file or a rollback copy is live while one runs. A file still executing stays until next time.
export const sweepBin = async (dir: string = binDir): Promise<void> => {
    if ((await livePidRecord(upgradeLockPath)) !== undefined) {
        return;
    }
    const names = await readdir(dir).catch(() => []);
    await Promise.all(names.filter(isLeftover).map(async (name) => await rm(join(dir, name), { force: true }).catch(() => undefined)));
};
