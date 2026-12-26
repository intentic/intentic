import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readTextIfExists } from "@intentic/base/fs";
import { cachedAsync, lastKnown } from "@intentic/base/held";
import { publishRuntimeChange } from "../seams/runtime-feed.js";

// Versions are read from the binaries themselves, not recipe pins: a pin describes what the next rebuild installs, not
// what the container has now. Exempted from the visible-tmux rule in terminal-run.ts, since this is not a user action.

const execFileAsync = promisify(execFile);

// Flags tried in order; `-version` (ffmpeg, java's spelling) is checked second since nothing else uses it.
const VERSION_FLAGS = ["--version", "-version"];

// Generous: a slow probe must read as slow, not missing; timeouts are never cached (see probeVersion).
const PROBE_TIMEOUT_MS = 30_000;
const MAX_BUFFER = 64 * 1024;

// Re-probed after this so a tool installed mid-session stops reading as pending without a container recreate.
const CACHE_TTL_MS = 5 * 60 * 1_000;
// Longer than one tool may take to answer both its flags: a first look at a tool is waited for.
const FIRST_PROBE_MS = VERSION_FLAGS.length * PROBE_TIMEOUT_MS + 5_000;

interface Probe {
    readonly version: string | undefined;
    readonly found: boolean;
}

type BinaryProbe = Probe & { readonly timedOut: boolean };

// A page never waits for a tool it has seen answer (2026-12-26): some sixty programs were started, and waited for, on each
// read of the Environment page more than five minutes after the last. It gets what each last said, and one that says
// something else since is a change of the environment. A tool that ran out of time is asked again on the next read, or one
// busy moment holds a present tool at 'unknown' for the rest of the window.
const cache = lastKnown<string, BinaryProbe>({
    refreshMs: (probe) => (probe.timedOut ? 0 : CACHE_TTL_MS),
    firstWaitMs: FIRST_PROBE_MS,
    same: (before, after) => before.found === after.found && before.version === after.version,
    changed: () => publishRuntimeChange("environment"),
});
// Filled by hand rather than through `get`: one dpkg query answers a whole batch of names.
const packageCache = cachedAsync<string, Probe>({ ttlMs: CACHE_TTL_MS });

interface ModuleProbeTarget {
    readonly name: string;
    readonly manifest: string;
}

// Cleared by the card's refresh button, so a fresh install doesn't need a restart to show up.
export const clearVersionCache = (): void => {
    cache.clear();
    packageCache.clear();
};

// First dotted number in the tool's output (`rustc 1.90.0`, `ffmpeg version 6.1.1-3`, a bare `1.2.4` from bun); build
// metadata after it is dropped.
export const parseVersion = (output: string): string | undefined => /(\d+\.\d+(?:\.\d+)?)/.exec(output)?.[1];

// One tool's version, or undefined if it has none; `found` distinguishes that from missing entirely. Any failure but
// ENOENT/EACCES still proves the binary exists, so it falls through to the next flag.
const probeOnce = async (bin: string): Promise<BinaryProbe> => {
    let found = false;
    let timedOut = false;
    for (const flag of VERSION_FLAGS) {
        try {
            const { stdout, stderr } = await execFileAsync(bin, [flag], { timeout: PROBE_TIMEOUT_MS, maxBuffer: MAX_BUFFER });
            const version = parseVersion(stdout) ?? parseVersion(stderr);
            if (version !== undefined) {
                return { version, found: true, timedOut: false };
            }
            found = true;
        } catch (error) {
            // ENOENT/EACCES is the only case that means no such command; other errors still came from a real binary.
            const code = (error as { code?: unknown }).code;
            if (code === "ENOENT" || code === "EACCES") {
                return { version: undefined, found: false, timedOut: false };
            }
            const output = `${(error as { stdout?: string }).stdout ?? ""}\n${(error as { stderr?: string }).stderr ?? ""}`;
            const version = parseVersion(output);
            if (version !== undefined) {
                return { version, found: true, timedOut: false };
            }
            // A killed process answered nothing because we stopped asking, not because it had nothing to say.
            timedOut = timedOut || (error as { killed?: boolean }).killed === true || code === "ETIMEDOUT";
            found = true;
        }
    }
    return { version: undefined, found, timedOut };
};

const probeVersion = async (bin: string): Promise<Probe> => {
    const probe = await cache.get(bin, async () => probeOnce(bin));
    return { version: probe?.version, found: probe?.found ?? false };
};

// Deduplicates candidates (callers' lists overlap) so cost scales with distinct binaries, not the recipe.
export const probeAll = async (bins: Iterable<string>): Promise<Map<string, Probe>> => {
    const unique = [...new Set(bins)];
    const probes = await Promise.all(unique.map(async (bin) => [bin, await probeVersion(bin)] as const));
    return new Map(probes);
};

// A manifest that is there but does not parse (an install writing it right now) is a module without a version, not a
// reason to answer the whole card with an error.
const probeModule = async (manifest: string): Promise<Probe> => {
    const text = await readTextIfExists(manifest);
    if (text === undefined) {
        return { version: undefined, found: false };
    }
    try {
        const { version } = JSON.parse(text) as { version?: unknown };
        return { version: typeof version === "string" && version !== "" ? version : undefined, found: true };
    } catch {
        return { version: undefined, found: true };
    }
};

// `ii` is dpkg's installed-and-configured; anything else (removed, config-only, half-installed) is not on disk.
const DPKG_FORMAT = "${Package}|${db:Status-Abbrev}|${Version}\\n";

// dpkg exits 1 when any name is unknown yet still prints the rest, so that output is an answer; no dpkg at all (a
// non-Debian host) is one too, of nothing installed. A query killed at the timeout, or one that failed any other way,
// answered nothing: `answered` is false, and what it printed is read for this call only.
export const queryDpkg = async (
    packages: readonly string[],
    run: typeof execFileAsync = execFileAsync,
): Promise<{ readonly stdout: string; readonly answered: boolean }> => {
    try {
        return { stdout: (await run("dpkg-query", ["-W", `-f=${DPKG_FORMAT}`, ...packages], { timeout: PROBE_TIMEOUT_MS, maxBuffer: MAX_BUFFER })).stdout, answered: true };
    } catch (error) {
        const { code, killed, stdout } = error as { code?: unknown; killed?: boolean; stdout?: string };
        return { stdout: stdout ?? "", answered: code === "ENOENT" || (typeof code === "number" && killed !== true) };
    }
};

// An apt package by name, for the ones whose name is no command (imagemagick ships `magick`, sysstat `iostat`); the
// version is the package's own with its epoch dropped, so `8:7.1.1.43+dfsg1` reads 7.1.1.
// Like probeVersion, a query that did not answer is never cached: one busy moment must not hold an installed package at
// "not installed" for the rest of the window.
export const probePackages = async (packages: Iterable<string>, query: typeof queryDpkg = queryDpkg): Promise<Map<string, Probe>> => {
    const result = new Map<string, Probe>();
    const stale: string[] = [];
    for (const name of new Set(packages)) {
        const cached = packageCache.peek(name);
        if (cached !== undefined) {
            result.set(name, cached);
        } else {
            stale.push(name);
        }
    }
    if (stale.length === 0) {
        return result;
    }
    const installed = new Map<string, string>();
    const answer = await query(stale);
    for (const line of answer.stdout.split("\n")) {
        const [name, status, version] = line.split("|");
        if (name !== undefined && status?.startsWith("ii") === true) {
            installed.set(name, version ?? "");
        }
    }
    for (const name of stale) {
        const version = installed.get(name);
        const probe: Probe = { version: version === undefined ? undefined : parseVersion(version.replace(/^\d+:/, "")), found: version !== undefined };
        if (answer.answered) {
            packageCache.set(name, probe);
        }
        result.set(name, probe);
    }
    return result;
};

// Prefix-installed npm modules have no binary on PATH; their manifest is the probe target.
export const probeModules = async (targets: Iterable<ModuleProbeTarget>): Promise<Map<string, Probe>> => {
    const manifests = new Map([...targets].map((target) => [target.name, target.manifest]));
    return new Map(await Promise.all([...manifests].map(async ([name, manifest]) => [name, await probeModule(manifest)] as const)));
};
