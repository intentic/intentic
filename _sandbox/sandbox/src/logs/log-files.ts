import { type FileHandle, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { LogFileEntry } from "@intentic/sandbox-contract/schemas/logs";
import { writeFileAtomic } from "@intentic/base/fs";
import { MARKER_FILE } from "../system/boot/restarts/boot-marker.js";
import { RESOURCE_METRICS_FILE } from "../system/resources/resource-metrics.js";
import { PERF_ROLLUPS_FILE } from "../system/resources/rollups/perf-rollup.js";
import { GPU_USE_FILE, HOST_CRASHES_FILE, RESTART_INTENT_FILE, RESTARTS_FILE } from "../system/boot/restarts/restart-record.js";
import { logsRoot } from "../seams/logs-root.js";
import { resolveWithin } from "../workspace/files/workspace-files-paths.js";
import { undefinedIfMissing } from "@intentic/base/errors";
import { tmuxOn, tmuxServers } from "../terminal/servers/tmux-servers.js";

// Daemon-owned debug logs under historyRoot/logs: terminal captures (terminals/), intentic CLI runs (intentic-runs/),
// daemon.log, and resource-metrics.jsonl. Kept under historyRoot, outside the agent's /work mount.

// Prune policy:
// - truncate a file over its cap to its newest whole lines (safe under append-only writers); the logs the diagnostics
//   tools read keep what the cut dropped as one older segment beside them (`daemon.log.1`), and the perf logs compress
//   the segment that cut replaces instead of dropping it (ARCHIVED), kept by age
// - never cut a file that is one JSON document (a CPU profile, a fatal-error report): cutting corrupts it, so it is kept
//   whole, and only past WHOLE_MAX_BYTES removed
// - leave the restart record's files alone (KEPT), and never cut a log that cuts itself (SELF_CAPPED)
// - remove a staging file a killed writer left behind (isStaging)
// - drop files idle past MAX_AGE_MS
// - keep only the newest files of each group: a directory that churns (terminals/ gains hundreds of pane captures an
//   hour) is counted on its own, so it never pushes out a CPU profile or a service log the boot just named
const MAX_FILE_BYTES = 5_000_000;
const TAIL_BYTES = 1_000_000;
const MAX_AGE_MS = 30 * 24 * 3_600_000;
const MAX_FILES = 100;
const WHOLE_MAX_BYTES = 200_000_000;

// Files at the top of the logs root counted apart from the rest, by first path segment.
const GROUP_CAPS = new Map([
    ["terminals", 200],
    ["raw-output", 100],
    ["output-cache", 100],
    // The record of test runs (output-cleaners' test-outcomes.mjs), one small file per run, which holds itself to 1000 by
    // its own rule (work runs pruned before baselines); this only keeps it out of the shared count.
    ["test-outcomes", 1200],
    // What each run of `suites` found (_tools/testing's run-record.ts), a file an hour: the 30 days MAX_AGE_MS keeps.
    ["test-results", 750],
]);

// The agents' failed commands and clean runs (command-runs-log.ts); named here, where its retention is, so the pruner
// needs nothing of the reader.
export const COMMAND_RUNS_FILE = "command-runs.jsonl";

// Each model request's prompt-cache reading, from the privacy gateway (prompt-cache-log.ts): a few hundred bytes a
// request, read back by `diagnostics cache`. Rotated like the others the diagnostics read, with no archive: a break worth
// finding shows again on the next turn.
export const PROMPT_CACHE_FILE = "prompt-cache.jsonl";

// Logs whose cut keeps an older segment: what the diagnostics tools read, so a cut never swings their reach from five
// days down to one. Before 2026-10-11 the cut dropped four fifths of daemon.log, and an investigation found the night
// it needed gone. Copy-and-truncate rather than rename, since pino's destination keeps writing to the file it opened.
const ROTATED = new Set(["daemon.log", "perf.jsonl", "client.jsonl", PERF_ROLLUPS_FILE, COMMAND_RUNS_FILE, PROMPT_CACHE_FILE]);

const DAY_MS = 24 * 3_600_000;

// Rotated logs whose older segment, when a cut is about to replace it, is gzipped beside them as `<log>.<time>.gz` rather
// than dropped, and kept while younger than `keepMs`: an archive written at T holds nothing newer than T, so everything
// from the last `keepMs` survives. `maxBytes` is a backstop over that log's archives, newest kept first. They count apart
// from the shared MAX_FILES, so a busy week cannot push out a CPU profile. On 2026-11-06 the slow spans ran 6 to 23 MB
// a day (git.run alone wrote ~6k lines a day) and kept only 38 hours in their 5 MB cap and one segment; they compress
// about ninefold, so a week costs 5 to 20 MB of archives. The rollups run up to 4 MB a day and compress about sixfold:
// two weeks cost under 10 MB.
const ARCHIVED = new Map([
    ["perf.jsonl", { keepMs: 8 * DAY_MS, maxBytes: 32_000_000 }],
    [PERF_ROLLUPS_FILE, { keepMs: 15 * DAY_MS, maxBytes: 16_000_000 }],
    // The agents' failed commands (command-runs-log.ts) are kept a month whatever their volume, since telling a failure
    // that stopped from one that still recurs takes weeks of conversations; a line is a few hundred bytes.
    [COMMAND_RUNS_FILE, { keepMs: 31 * DAY_MS, maxBytes: 16_000_000 }],
    // A sample a minute, archived by its writer (SELF_CAPPED below): 9 to 18 KB each on a busy machine, which compress
    // about twelvefold, so a week costs about 10 MB where the 40 MB the live file was held to had come down to two days.
    [RESOURCE_METRICS_FILE, { keepMs: 8 * DAY_MS, maxBytes: 32_000_000 }],
]);

// `<log>.<ISO time with - for :>.gz`, so names sort as times do.
const ARCHIVE_NAME = /^(.+)\.(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:\.\d{3})?Z)\.gz$/;

const archiveName = (path: string, at: number): string => `${path}.${new Date(at).toISOString().replaceAll(":", "-")}.gz`;

// The archived log a file is an archive of, by root-relative name; undefined for anything else.
const archivedLogOf = (name: string): string | undefined => {
    const log = ARCHIVE_NAME.exec(name)?.[1];
    return log !== undefined && ARCHIVED.has(log) ? log : undefined;
};

// The restart record's own files (system/boot/): the previous run's exit marker, the intent a restart's asker left, and
// the boot log the `restarts` tool reads, which its writer bounds itself, and the host's crashes that explain a restart
// (also bounded by its writer, hosts/gpu/host-crashes.ts), with the record of what used the GPU that decides whether a
// crash pauses GPU work (hosts/gpu/gpu-use.ts, bounded by its writer too). Read at boot and by `ic`, never cut or
// evicted, however long the sandbox sat stopped.
const KEPT = new Set([MARKER_FILE, RESTART_INTENT_FILE, RESTARTS_FILE, HOST_CRASHES_FILE, GPU_USE_FILE]);

// Extensions of files that are one document rather than lines: JSON, or a compressed stream a cut would corrupt.
const WHOLE_FILE = /\.(?:cpuprofile|heapprofile|heapsnapshot|json|gz)$/;

// Logs whose writer cuts them to a cap of its own, under the queue its appends go through (system/resources/
// resource-metrics.ts), and archives what the cut drops through archiveLines: a cut here could only race those appends.
// Still evicted by age and count like any other.
const SELF_CAPPED = new Set([RESOURCE_METRICS_FILE]);

// A file mid-write: the staging name an atomic write renames into place (`.<name>.<random>.tmp`, stagingOf in
// @intentic/base/fs; pane-log-clean and the capped logs write through it), or `<name>.tmp`, the fixed one pane-log-clean
// used before 2026-10-12. Never a log of its own, so never listed or cut; one a killed writer left behind is removed
// once it has sat idle for longer than any write takes.
const isStaging = (path: string): boolean => basename(path).endsWith(".tmp");
const STAGING_IDLE_MS = 3_600_000;

const relativeName = (root: string, path: string): string => relative(root, path).split(sep).join("/");

/** The older segment a rotated log keeps beside itself; readers go on into it once the live file is exhausted. */
export const rotatedSegment = (path: string): string => `${path}.1`;

/** The compressed segments an ARCHIVED log keeps beside itself, newest first; readers go on into them after `.1`. */
export const archivedSegments = async (path: string): Promise<string[]> => {
    const entries = await readdir(dirname(path)).catch((): string[] => []);
    const log = basename(path);
    return entries
        .filter((entry) => ARCHIVE_NAME.exec(entry)?.[1] === log)
        .toSorted()
        .toReversed()
        .map((entry) => join(dirname(path), entry));
};

export { logsRoot };

// Every file under root, staging files included.
const walkFiles = async (root: string): Promise<string[]> => {
    try {
        const entries = await readdir(root, { recursive: true, withFileTypes: true });
        return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
    } catch {
        return [];
    }
};

// Every log file under root, newest first, named as root-relative posix paths for the /logs route.
export const listLogFiles = async (root: string): Promise<LogFileEntry[]> => {
    const files = await Promise.all(
        (await walkFiles(root)).filter((path) => !isStaging(path)).map(async (path) => {
            // Raced a prune delete, the file is simply gone.
            const info = await stat(path).catch(undefinedIfMissing);
            return info === undefined ? undefined : { name: relativeName(root, path), sizeBytes: info.size, modifiedAt: Math.round(info.mtimeMs) };
        }),
    );
    return files.filter((file) => file !== undefined).toSorted((a, b) => b.modifiedAt - a.modifiedAt);
};

// `chunk` from `cut` on, moved forward past the first line break unless `chunk[cut - 1]` is one, so a JSONL tail never
// opens on half a line. A cut with no line break after it is one line's own tail and is kept whole.
const lineAligned = (chunk: Buffer, cut: number): Buffer => {
    if (cut === 0) {
        return chunk;
    }
    const newline = chunk.indexOf(0x0a, cut - 1);
    return newline === -1 ? chunk.subarray(cut) : chunk.subarray(newline + 1);
};

// The newest `bytes` of an open file `size` bytes long, starting on a whole line, read from where they begin: what is
// before them never enters memory, however large the file has grown.
const alignedTail = async (handle: FileHandle, size: number, bytes: number): Promise<Buffer> => {
    const length = Math.min(bytes, size);
    // One byte before the cut rides along, so lineAligned can tell a cut that already fell on a line boundary.
    const lead = length < size ? 1 : 0;
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length + lead), 0, length + lead, size - length - lead);
    return lineAligned(buffer.subarray(0, bytesRead), lead);
};

// Newest `bytes` of a log file, starting on a whole line; undefined for a missing file or a name that escapes root (404).
export const tailLogFile = async (root: string, name: string, bytes: number): Promise<{ sizeBytes: number; text: string } | undefined> => {
    const target = resolveWithin(root, name);
    if (target === undefined) {
        return undefined;
    }
    let handle: FileHandle;
    try {
        handle = await open(target, "r");
    } catch {
        return undefined;
    }
    try {
        const size = (await handle.stat()).size;
        return { sizeBytes: size, text: (await alignedTail(handle, size, bytes)).toString("utf8") };
    } finally {
        await handle.close();
    }
};

interface PrunedFile {
    readonly path: string;
    readonly size: number;
    readonly mtimeMs: number;
}

// The count a file is held to: its directory's own when that directory churns, the shared one otherwise.
const groupOf = (root: string, path: string): string => {
    const name = relativeName(root, path);
    const first = name.split("/")[0] ?? "";
    return name.includes("/") && GROUP_CAPS.has(first) ? first : "";
};

// Files past their group's count, from a newest-first list.
const pastCount = (root: string, newestFirst: readonly PrunedFile[]): PrunedFile[] => {
    const counted = new Map<string, number>();
    return newestFirst.filter((file) => {
        const group = groupOf(root, file.path);
        const seen = (counted.get(group) ?? 0) + 1;
        counted.set(group, seen);
        return seen > (GROUP_CAPS.get(group) ?? MAX_FILES);
    });
};

// Cuts a line log to its newest whole lines. Only what is kept is read: a log storm between two passes can grow a file
// far past its cap, and reading it whole would put all of it in the daemon's heap. A rotated log's dropped head (its
// newest part, up to a cap's worth) goes to its older segment first, so a crash between the two writes duplicates lines
// rather than losing them. Read-then-rewrite can drop an append racing the rewrite; acceptable for debug logs at these
// caps. The live file is rewritten in place, never renamed over: pino's destination keeps writing to the file it
// opened, and after a rename that would be a file no name reaches. The older segment nobody holds open, so it is
// replaced whole, and a reader never meets half of it.
// The older segment an ARCHIVED log's cut is about to replace, gzipped beside it under the time of the cut. Done before
// the live file is read, so the read-then-rewrite stays as short as for any other log; a crash after it leaves the
// segment in both places, a duplicate rather than a loss.
const archiveSegment = async (path: string, now: number): Promise<void> => {
    const previous = await readFile(rotatedSegment(path)).catch(undefinedIfMissing);
    if (previous !== undefined && previous.length > 0) {
        await archiveLines(path, previous, now);
    }
};

const gzipAsync = promisify(gzip);

/** Keeps `lines` a log is about to drop as a compressed archive beside it, under the time of the cut; readers find it through archivedSegments. */
export const archiveLines = async (path: string, lines: Buffer, now: number = Date.now()): Promise<void> => {
    await writeFileAtomic(archiveName(path, now), await gzipAsync(lines));
};

const cutToTail = async (root: string, path: string, now: number): Promise<void> => {
    if (ARCHIVED.has(relativeName(root, path))) {
        await archiveSegment(path, now);
    }
    const handle = await open(path, "r");
    let tail: Buffer;
    let segment: Buffer | undefined;
    try {
        const size = (await handle.stat()).size;
        tail = await alignedTail(handle, size, TAIL_BYTES);
        if (ROTATED.has(relativeName(root, path))) {
            segment = await alignedTail(handle, size - tail.length, MAX_FILE_BYTES - TAIL_BYTES);
        }
    } finally {
        await handle.close();
    }
    if (segment !== undefined) {
        await writeFileAtomic(rotatedSegment(path), segment);
    }
    await writeFile(path, tail);
};

// An ARCHIVED log's archives past its age, or past its byte cap counted from the newest.
const pastArchiveKeep = (root: string, archives: readonly PrunedFile[], now: number): PrunedFile[] => {
    const bytes = new Map<string, number>();
    return archives
        .toSorted((a, b) => b.mtimeMs - a.mtimeMs)
        .filter((file) => {
            const log = archivedLogOf(relativeName(root, file.path)) ?? "";
            const keep = ARCHIVED.get(log);
            const total = (bytes.get(log) ?? 0) + file.size;
            bytes.set(log, total);
            return keep === undefined || now - file.mtimeMs > keep.keepMs || total > keep.maxBytes;
        });
};

export const pruneLogFiles = async (root: string, now: number = Date.now()): Promise<void> => {
    const files: PrunedFile[] = [];
    const staged: PrunedFile[] = [];
    const archives: PrunedFile[] = [];
    for (const path of (await walkFiles(root)).filter((candidate) => !KEPT.has(relativeName(root, candidate)))) {
        // Undefined when already gone.
        const info = await stat(path).catch(undefinedIfMissing);
        if (info !== undefined) {
            const kind = isStaging(path) ? staged : archivedLogOf(relativeName(root, path)) === undefined ? files : archives;
            kind.push({ path, size: info.size, mtimeMs: info.mtimeMs });
        }
    }
    await Promise.all(staged.filter((file) => now - file.mtimeMs > STAGING_IDLE_MS).map((file) => rm(file.path, { force: true })));
    await Promise.all(pastArchiveKeep(root, archives, now).map((file) => rm(file.path, { force: true })));
    const live = files.filter((file) => now - file.mtimeMs <= MAX_AGE_MS).toSorted((a, b) => b.mtimeMs - a.mtimeMs);
    const counted = new Set(pastCount(root, live));
    const whole = live.filter((file) => WHOLE_FILE.test(file.path));
    const evicted = [
        ...files.filter((file) => now - file.mtimeMs > MAX_AGE_MS),
        ...counted,
        ...whole.filter((file) => !counted.has(file) && file.size > WHOLE_MAX_BYTES),
    ];
    await Promise.all(evicted.map((file) => rm(file.path, { force: true })));
    await Promise.all(
        live
            .filter(
                (file) =>
                    !counted.has(file) && !WHOLE_FILE.test(file.path) && !SELF_CAPPED.has(relativeName(root, file.path)) && file.size > MAX_FILE_BYTES,
            )
            .map((file) => cutToTail(root, file.path, now)),
    );
};

// Global tmux hooks pipe every pane through pane-log-clean, which owns the file and renders the screen instead of raw
// escapes. Session name is sanitized; paired with pane id for a unique file name.
const pipeHook = (dir: string): string =>
    `pipe-pane -o "mkdir -p ${dir}; exec pane-log-clean ${dir}/#{s|[^a-zA-Z0-9_.-]|_|:session_name}-#{pane_id}.log #{pane_width} #{pane_height} #{pane_pid}"`;

// Matches INTENTIC_TERMINAL_LOGS_DIR (bootstrap/daemon-env.ts); bin/tmux-run composes `$dir/$session-$pane.log` from it for the output
// filter's footer.
export const terminalLogsDir = (historyRoot: string): string => join(logsRoot(historyRoot), "terminals");

const tmuxLogHooks = (historyRoot: string): string[][] => {
    const dir = terminalLogsDir(historyRoot);
    return ["session-created", "after-new-window", "after-split-window"].map((hook) => ["set-hook", "-g", hook, pipeHook(dir)]);
};

// Re-arms hooks on a tmux server that outlived a daemon restart; tmux.conf (Dockerfile) covers server start.
// Best-effort no-op when tmux is absent (local dev, tests).
export const applyTmuxLogHooks = async (historyRoot: string): Promise<void> => {
    for (const server of tmuxServers()) {
        for (const args of tmuxLogHooks(historyRoot)) {
            await tmuxOn(server, args).catch(() => undefined);
        }
    }
};
