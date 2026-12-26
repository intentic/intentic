import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { cachedAsync } from "@intentic/base/held";
import type { EnvironmentDrift, RuntimeInstall } from "@intentic/sandbox-contract/schemas/environment";
import { z } from "zod";
import { liveAppliedAtMs } from "./live/live-environment.js";

const execFileAsync = promisify(execFile);

// What the live container has that the image did not, observed rather than parsed from a command: the ledger says why
// something was installed, this module says whether it is actually there, and the auto-drafter only acts when both
// agree.
// - apt: read from dpkg.log's exact package names and timestamps, since dpkg's own archive mtimes are useless for a
//   time comparison.
// - everything else: an mtime sweep over known install prefixes against the container's birth
//   (PID 1's start time, from /proc/1/stat).

// USER_HZ for /proc's starttime; always 100 on this image's Linux, cheaper than spawning getconf for it.
const CLOCK_TICKS_PER_SECOND = 100;

// bornAt reads differ by clock-read jitter, so "same container" is a tolerance, not an equality.
export const SAME_BIRTH_MS = 5_000;

// PID 1's start time is immutable for the container's life, so cache the first successful reading instead of re-reading
// /proc/1/stat and /proc/uptime on every GET /environment call.
let bornAtCached: number | undefined;

export const containerBornAtMs = async (): Promise<number> => {
    if (bornAtCached !== undefined) {
        return bornAtCached;
    }
    const [statLine, uptimeLine] = await Promise.all([readFile("/proc/1/stat", "utf8"), readFile("/proc/uptime", "utf8")]);
    // comm field is parenthesised and may contain spaces; everything after the last ')' is fixed-format.
    const fields = statLine
        .slice(statLine.lastIndexOf(")") + 2)
        .trim()
        .split(" ");
    // Field 22 of the full line; fields[0] here is field 3 (state), so starttime sits at index 19.
    const startTicks = Number(fields[19]);
    const uptimeSeconds = Number(uptimeLine.split(" ")[0]);
    if (!Number.isFinite(startTicks) || !Number.isFinite(uptimeSeconds)) {
        throw new Error("unreadable /proc/1/stat or /proc/uptime");
    }
    bornAtCached = Date.now() - Math.round((uptimeSeconds - startTicks / CLOCK_TICKS_PER_SECOND) * 1000);
    return bornAtCached;
};

// What "installed since" is read against: the container's birth, or the end of a live apply when one came later
// (live/live-environment.ts). Every file an apply placed is newer than the birth and none of it is a runtime install; an
// install made before the apply is no longer told apart from what the apply brought, and goes with the next recreate
// all the same. The drift's `bornAt` stays the birth: it says which container a reading is about.
export const installedSinceMs = (bornAtMs: number, appliedAtMs: number | undefined = liveAppliedAtMs()): number => Math.max(bornAtMs, appliedAtMs ?? 0);

// Matches dpkg install/remove/purge lines; a later remove or purge cancels an earlier install entry.
const DPKG_ACTION = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) (install|remove|purge) (\S+?)(?::\S+)? /;

export const dpkgInstallsSince = (log: string, sinceMs: number): string[] => {
    const packages = new Set<string>();
    for (const line of log.split("\n")) {
        const match = DPKG_ACTION.exec(line);
        if (match === null) {
            continue;
        }
        const [, at, action, name] = match;
        if (action === "install" && Date.parse(at!.replace(" ", "T")) > sinceMs) {
            packages.add(name!);
        } else if (action !== "install") {
            packages.delete(name!);
        }
    }
    return [...packages];
};

// Hand-install landing spots only; cargo/rustup appear twice for two different install routes.
const DRIFT_ROOTS = [
    "/usr/local/bin",
    "/usr/local/sbin",
    "/usr/local/lib",
    "/usr/local/share",
    "/usr/local/include",
    "/usr/local/etc",
    "/usr/local/cargo/bin",
    "/usr/local/rustup/toolchains",
    "/root/.cargo/bin",
    "/root/.rustup/toolchains",
    "/root/.local/bin",
    "/root/.local/lib",
    "/root/.local/share",
    "/root/go/bin",
    "/root/.cache/ms-playwright",
    "/opt",
];

// Daemon's own runtime writes; excluded so its own bookkeeping never reports as session-caused drift.
const DRIFT_IGNORES = ["/.local/share/intentic/", "/.local/share/pki/", "/ms-playwright/b/"];

// Entries kept after collapsing; the card shows drift as a paragraph, not a full file inventory.
const MAX_PATHS = 40;
// A dir this deep with this many new files collapses to one entry; depth 4 keeps /usr/local/bin itemized.
const COLLAPSE_DEPTH = 4;
const COLLAPSE_AT = 4;

const segmentsOf = (path: string): string[] => path.split("/").filter((segment) => segment !== "");

export const collapseDriftPaths = (paths: readonly string[], limit = MAX_PATHS): string[] => {
    const counts = new Map<string, number>();
    for (const path of paths) {
        const segments = segmentsOf(path);
        for (let depth = COLLAPSE_DEPTH; depth < segments.length; depth += 1) {
            const dir = `/${segments.slice(0, depth).join("/")}`;
            counts.set(dir, (counts.get(dir) ?? 0) + 1);
        }
    }
    const out: string[] = [];
    const seen = new Set<string>();
    for (const path of [...paths].toSorted()) {
        const segments = segmentsOf(path);
        let entry = path;
        // The shallowest qualifying ancestor, so one download is one entry rather than one per subdirectory.
        for (let depth = COLLAPSE_DEPTH; depth < segments.length; depth += 1) {
            const dir = `/${segments.slice(0, depth).join("/")}`;
            const count = counts.get(dir) ?? 0;
            if (count >= COLLAPSE_AT) {
                entry = `${dir}/ (${count} files)`;
                break;
            }
        }
        if (!seen.has(entry)) {
            seen.add(entry);
            out.push(entry);
        }
    }
    return out.length > limit ? [...out.slice(0, limit), `… and ${out.length - limit} more`] : out;
};

/* HOW LONG THE WALK MAY TAKE (2026-11-06). It stats every file under the roots, about 150,000 on a sandbox measured, most
   of them SDKs and installs baked into /opt, and on a machine short of memory those inodes are read from disk again
   each time. A fixed minute killed it on three nights running (daemon.log: "drift sweep failed", find SIGTERM), and
   each tick started it over from nothing, so it never finished and all its I/O was spent for no answer. So a walk that
   runs out of its time gets twice as long the next time, up to WALK_LIMIT_MAX_MS, and one that finishes sets the next
   limit to twice what it took, never under the minute: a walk that needs 90 s keeps three minutes rather than dropping
   back to one and being killed every other tick. `find` is the child itself, not a shell around it, so running out of
   time stops the walk; under `sh -c` the timeout killed the shell and left find reading the disk. What a finished walk
   reports is unchanged. */
export const WALK_LIMIT_MS = 60_000;
const WALK_LIMIT_MAX_MS = 8 * WALK_LIMIT_MS;

/** The next walk's time limit, after a walk under `limitMs` that finished or was stopped for running out of it. */
export const nextWalkLimit = (limitMs: number, ranOut: boolean, tookMs = 0): number =>
    Math.min(ranOut ? limitMs * 2 : Math.max(WALK_LIMIT_MS, tookMs * 2), WALK_LIMIT_MAX_MS);

let walkLimitMs = WALK_LIMIT_MS;

// What execFile's error carries when it stopped the child for running past its timeout, rather than it failing on its own.
const RanOutSchema = z.object({ killed: z.literal(true) });
// What it carries when find exited non-zero on its own: a path it could not read, with the rest of its answer.
const PartialWalkSchema = z.object({ code: z.number(), stdout: z.string() });

const pathDrift = async (bornAtMs: number): Promise<string[]> => {
    // Compared against the birth time itself (GNU find's `-newermt @<seconds>`), not a sentinel file stamped with it: that
    // file sat at a fixed name in /tmp, which the agents share, and a link planted there turned its write into root's.
    const bornAt = `@${(bornAtMs / 1000).toFixed(3)}`;
    const roots = DRIFT_ROOTS.filter((root) => existsSync(root));
    if (roots.length === 0) {
        return [];
    }
    const started = Date.now();
    const stdout = await execFileAsync("find", [...roots, "-xdev", "-newermt", bornAt, "-not", "-type", "d", "-print"], {
        timeout: walkLimitMs,
        maxBuffer: 32 * 1024 * 1024,
    }).then(
        (walked) => walked.stdout,
        (error: Error) => {
            if (RanOutSchema.safeParse(error).success) {
                walkLimitMs = nextWalkLimit(walkLimitMs, true);
                throw error;
            }
            // One bad path doesn't blank the output, as the shell's `|| true` kept it.
            const partial = PartialWalkSchema.safeParse(error);
            if (!partial.success) {
                throw error;
            }
            return partial.data.stdout;
        },
    );
    walkLimitMs = nextWalkLimit(walkLimitMs, false, Date.now() - started);
    const paths = stdout.split("\n").filter((line) => line !== "" && !DRIFT_IGNORES.some((ignore) => line.includes(ignore)));
    return collapseDriftPaths(paths);
};

// Cached briefly so the click-triggered refresh and the timed sweep don't repeat the same find walk.
const CACHE_TTL_MS = 5 * 60_000;
const cached = cachedAsync<undefined, EnvironmentDrift>({ ttlMs: CACHE_TTL_MS });

export const clearDriftCache = (): void => {
    cached.clear();
};

const readDrift = async (): Promise<EnvironmentDrift> => {
    const bornAt = await containerBornAtMs();
    const since = installedSinceMs(bornAt);
    const log = await readFile("/var/log/dpkg.log", "utf8").catch(() => "");
    return {
        bornAt,
        at: Date.now(),
        apt: dpkgInstallsSince(log, since),
        paths: await pathDrift(since),
    };
};

export const computeDrift = async (): Promise<EnvironmentDrift> => cached.get(undefined, readDrift);

// Whether a ledger entry is actually present in the container, the gate against a one-off experiment, a failed install,
// or a stale line. Checked kind by kind: a targeted stat is cheaper and sharper than searching the collapsed display
// paths.

const newerThan = async (path: string, bornAtMs: number): Promise<boolean> => {
    const info = await stat(path).catch(() => undefined);
    return info !== undefined && info.mtimeMs > bornAtMs;
};

const CARGO_BINS = ["/usr/local/cargo/bin", "/root/.cargo/bin"];
const RUSTUP_TOOLCHAINS = ["/usr/local/rustup/toolchains", "/root/.rustup/toolchains"];
const NPM_GLOBALS = ["/usr/local/lib/node_modules"];
const PLAYWRIGHT_CACHE = "/root/.cache/ms-playwright";

const anyNewer = async (paths: readonly string[], bornAtMs: number): Promise<boolean> => {
    const checks = await Promise.all(paths.map((path) => newerThan(path, bornAtMs)));
    return checks.some(Boolean);
};

export const installLive = async (entry: Pick<RuntimeInstall, "tool" | "kind">, drift: EnvironmentDrift): Promise<boolean> => {
    const { tool, kind } = entry;
    switch (kind) {
        case "apt":
            return drift.apt.includes(tool);
        case "cargo":
            return anyNewer(
                CARGO_BINS.map((dir) => join(dir, tool)),
                drift.bornAt,
            );
        case "rustup-target": {
            for (const root of RUSTUP_TOOLCHAINS.filter((dir) => existsSync(dir))) {
                const toolchains = await readdir(root).catch(() => []);
                if (
                    await anyNewer(
                        toolchains.map((toolchain) => join(root, toolchain, "lib", "rustlib", tool)),
                        drift.bornAt,
                    )
                ) {
                    return true;
                }
            }
            return false;
        }
        case "npm":
            return anyNewer(
                NPM_GLOBALS.map((dir) => join(dir, tool)),
                drift.bornAt,
            );
        case "playwright": {
            const entries = await readdir(PLAYWRIGHT_CACHE).catch(() => []);
            return anyNewer(
                entries.filter((name) => name.startsWith(tool)).map((name) => join(PLAYWRIGHT_CACHE, name)),
                drift.bornAt,
            );
        }
        default: {
            // No known landing spot: falls back to the display sweep, normalised for pip's `-` vs site-packages' `_`.
            const needle = tool.toLowerCase().replaceAll("_", "-");
            return drift.paths.some((path) => path.toLowerCase().replaceAll("_", "-").includes(needle));
        }
    }
};
