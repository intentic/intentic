import { mkdir, readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { forkedExec } from "@intentic/base/git";
import { LIVE_ENVIRONMENT_PATH, type LiveEnvironment, LiveEnvironmentSchema } from "@intentic/sandbox-contract/schemas/environment";
import type { Logger } from "pino";
import { CONTAINER_SECRET_ENV } from "../../env.config.js";
import { DAEMON_ONLY_ENV } from "../../seams/workload-stamp.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { watchFileChanges } from "../../store/plain-files/file-changes.js";
import { isNoTmuxServer } from "../../terminal/tmux-server.js";

/* A BUILD PUT INTO THIS CONTAINER WITHOUT A RESTART (`ic sandbox apply`, the Environment card's "Apply now").

The container was created from one approved overlay and stamped with its hash (SANDBOX_ENVIRONMENT_HASH), which nothing
can change on a running container. A live apply then puts a newer build's files into it, the layers the new build adds
and nothing else, and writes the marker last (LIVE_ENVIRONMENT_PATH), in the container's own filesystem: it lives
exactly as long as the files it describes, since a recreate starts from an image again and the marker goes with them.

This module reads that marker for the rest of the daemon:
- which overlay this container runs now (overlay.ts runningBuild), so the card stops asking for a rebuild the apply
  already did, and every comparison against "what it runs" (contents, runner parity, the needs) sees the new build;
- the new build's `ENV` values, put into this process's environment and the tmux server's, so every program the daemon
  starts from now on (a turn, a terminal, a check, a service) sees them. A shell already open keeps the values it started
  with, as any running process does: it is a new terminal, or the next turn, that sees them;
- when it was applied, the baseline the drift sweep reads "installed since" against (drift.ts), since every file the
  apply placed is newer than the container's birth and none of them is a runtime install.

The marker is believed only when it names the overlay this container was created with (`from`): one carried in from
anywhere else (an image committed from a live-applied container) describes some other container. It is written as root
by ic through `docker exec`; an agent here could write one too, which only changes what the card says about this
sandbox, never what ic builds (ic keeps its own record of what it applied, on the host). */

/** The marker, believed: undefined when there is none, it does not parse, or it describes a container created from another overlay. Pure. */
export const liveEnvironmentOf = (text: string | undefined, createdHash: string): LiveEnvironment | undefined => {
    if (text === undefined || text.trim() === "") {
        return undefined;
    }
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        // allow(silent-catch): a marker cut short is no marker; the build the container was created from is what it runs.
        return undefined;
    }
    const parsed = LiveEnvironmentSchema.safeParse(raw);
    if (!parsed.success || (parsed.data.from ?? "") !== createdHash.trim()) {
        return undefined;
    }
    return parsed.data;
};

/** The marker as the file holds it now, believed or not (liveEnvironmentOf). */
export const readLiveEnvironment = async (createdHash: string, path: string = LIVE_ENVIRONMENT_PATH): Promise<LiveEnvironment | undefined> =>
    // allow(silent-catch): no marker is the usual case, every container no live apply touched.
    liveEnvironmentOf(await readFile(path, "utf8").catch(() => undefined), createdHash);

// The marker as followLiveEnvironment last read it, so what reads it on every request (runningBuild, the drift sweep)
// reads memory rather than the disk. Undefined until it is followed: a process that never follows it (a test, the
// image's own composer) reads every container as running the build it was created from.
// allow(module-state): this one process's view of one file in its own container, which ends with the process.
let held: LiveEnvironment | undefined;

/** The live apply this container carries, as last read, when it was made over the overlay `createdHash`. */
export const liveEnvironmentNow = (createdHash: string): LiveEnvironment | undefined =>
    held !== undefined && (held.from ?? "") === createdHash.trim() ? held : undefined;

/** When the live apply this container carries was made, in epoch milliseconds: the drift sweep's baseline (drift.ts). */
export const liveAppliedAtMs = (): number | undefined => held?.at;

// Names the daemon keeps to itself or stamps on its own: never taken from a build's ENV, which ic leaves out already
// (live_apply/decide.rs RESERVED_PREFIXES); checked again here, since the marker is a file in the container.
const RESERVED_PREFIXES = ["SANDBOX_", "INTENTIC_", "HOST_"] as const;
const NEVER_ADOPTED: ReadonlySet<string> = new Set([...CONTAINER_SECRET_ENV, ...DAEMON_ONLY_ENV]);
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** The marker's ENV values a process this daemon starts may be given. Pure. */
export const adoptableEnv = (env: Readonly<Record<string, string>>): Record<string, string> =>
    Object.fromEntries(
        Object.entries(env).filter(
            ([name, value]) => ENV_NAME.test(name) && !RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix)) && !NEVER_ADOPTED.has(name) && !value.includes("\0"),
        ),
    );

/** What one adoption changed: names set to a new value, and names given back the value they had before (undefined: unset). */
export interface EnvChange {
    readonly set: Readonly<Record<string, string>>;
    readonly restored: Readonly<Record<string, string | undefined>>;
}

/**
 * Keeps `env` (this process's environment) holding the values a marker asks for. Each name's own value is remembered the
 * first time a marker sets it, and given back when a later marker no longer names it; what each call changed is answered.
 */
export const createEnvAdoption = (env: NodeJS.ProcessEnv = process.env): ((wanted: Readonly<Record<string, string>>) => EnvChange) => {
    const before = new Map<string, string | undefined>();
    return (wanted) => {
        const set: Record<string, string> = {};
        const restored: Record<string, string | undefined> = {};
        for (const [name, value] of Object.entries(wanted)) {
            if (!before.has(name)) {
                before.set(name, env[name]);
            }
            if (env[name] !== value) {
                env[name] = value;
                set[name] = value;
            }
        }
        for (const [name, value] of before) {
            if (Object.hasOwn(wanted, name)) {
                continue;
            }
            before.delete(name);
            if (value === undefined) {
                delete env[name];
            } else {
                env[name] = value;
            }
            restored[name] = value;
        }
        return { set, restored };
    };
};

// The tmux server every pane is forked from keeps an environment of its own, which a new pane takes rather than the
// daemon's: each changed name is set there too. No server yet is nothing to do: it starts from this process's
// environment, which already holds them.
const tellTmux = async (change: EnvChange, logger: Pick<Logger, "warn">): Promise<void> => {
    const lines = [
        ...Object.entries(change.set).map(([name, value]) => ["set-environment", "-g", name, value]),
        ...Object.entries(change.restored).map(([name, value]) => (value === undefined ? ["set-environment", "-g", "-u", name] : ["set-environment", "-g", name, value])),
    ];
    for (const args of lines) {
        try {
            await forkedExec("tmux", args, { timeout: 10_000 });
        } catch (error) {
            if (isNoTmuxServer(error)) {
                return;
            }
            logger.warn({ err: error, name: args.at(-2) }, "live environment: a new terminal will not see this variable until the next restart");
        }
    }
};

export interface LiveEnvironmentDeps {
    // The overlay hash this container was created with (config.sandbox.environmentHash).
    readonly createdHash: string;
    readonly logger: Pick<Logger, "info" | "warn">;
    // Told each time the marker moves (the drift sweep's cache, for one).
    readonly changed?: () => void;
    readonly path?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly tmux?: (change: EnvChange) => Promise<void>;
}

export interface LiveEnvironmentFollow {
    // Stops watching and forgets the marker read.
    readonly stop: () => void;
    // Settles once the first read is done.
    readonly looked: Promise<void>;
}

/**
 * Reads the marker and adopts its ENV values now (a daemon restarted inside a live-applied container starts from the
 * container's creation environment), then again whenever ic writes a new one.
 */
export const followLiveEnvironment = (deps: LiveEnvironmentDeps): LiveEnvironmentFollow => {
    const path = deps.path ?? LIVE_ENVIRONMENT_PATH;
    const adopt = createEnvAdoption(deps.env);
    const tmux = deps.tmux ?? ((change: EnvChange) => tellTmux(change, deps.logger));
    let seen: string | undefined;
    let stopped = false;
    const look = async (): Promise<void> => {
        const live = await readLiveEnvironment(deps.createdHash, path);
        const key = live === undefined ? "" : JSON.stringify(live);
        if (stopped || key === seen) {
            return;
        }
        const first = seen === undefined;
        seen = key;
        held = live;
        const change = adopt(adoptableEnv(live?.env ?? {}));
        const names = [...Object.keys(change.set), ...Object.keys(change.restored)];
        if (live !== undefined || !first) {
            deps.logger.info({ hash: live?.hash, names }, "live environment: this container runs a build applied without a restart");
        }
        if (names.length > 0) {
            void tmux(change);
        }
        if (!first) {
            deps.changed?.();
            publishRuntimeChange("environment");
        }
    };
    let unwatch: (() => void) | undefined;
    const looked = (async () => {
        // ic makes the directory when it writes the marker; made here first so there is a directory to watch.
        // allow(silent-catch): an unwritable /var/lib leaves the marker read once, at boot.
        await mkdir(dirname(path), { recursive: true }).catch(() => undefined);
        await look();
        // ic writes `<name>.tmp` and renames it over the marker, which the watch sees as the marker's own name.
        unwatch = stopped ? undefined : watchFileChanges(dirname(path), new Set([basename(path)]), () => void look());
    })();
    return {
        looked,
        stop: () => {
            stopped = true;
            unwatch?.();
            held = undefined;
        },
    };
};
