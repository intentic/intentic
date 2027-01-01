import { createHash } from "node:crypto";
import { type Rounds, startRounds } from "../../device/sandbox-rounds/ic-rounds.js";
import type { FleetContext } from "../context.js";
import { INSPECT_FORMAT, jobContainerIds, jobContainersOf, RUNNING_LS_ARGS } from "../keeper/stray-containers.js";
import { answered } from "../sys.js";
import type { MemoryConfig } from "./memory-config.js";

/* THE ENGINE'S MEMORY GUARD (2026-12-08, the guard 2026-12-09). CI's job containers start without `--memory` (ci.yml),
   and the test-memory pool (slots/) sizes their test workers, not their typechecks and builds: one verify group reached
   9 to 11 GiB, and two at once filled omen's 22 GB WSL VM on 2026-12-05, 12-08 and 12-09. A Linux VM out of memory
   with swap left kills nothing. It pages until nothing answers, and Windows restarts the VM with every runner and job.

   Two parts, both kept by one small container this round keeps running (`intentic-ci-memory-guard`):
   - the ceiling: every container together may use the engine's memory less a headroom, with little swap
     (memory-config.ts), so whatever happens stays inside the containers and the runners, the engine and the VM keep
     answering;
   - the guard: the ceiling alone is not enough. A cgroup at its limit with page cache left to evict re-reads it instead
     of killing anything: on 2026-12-09 the containers sat at the ceiling with 60 to 98% "full" memory pressure for 36
     minutes. So once the containers' full pressure has stayed at `pressurePercent` or more for `pressureSeconds`, the
     guard kills one container whole (its cgroup.kill), as systemd-oomd does for the units it can see, then waits a
     minute before judging again: the largest that is not a CI job's when one holds 1 GiB or more (a runner sandbox,
     another sandbox's image builder: on 2026-12-09 shinobi-society's builder held 3 to 12 GB beside a lone 12 GB
     verify-core), since the host's CI comes first, as it does for the drive (host-reserve); else the largest CI job,
     whose job fails with exit 137.

   Under the cgroupfs driver, Docker Desktop's, every container's cgroup is under `/docker`. That is the engine's
   cgroup, outside this distro's view, so the guard runs privileged in the engine's cgroup namespace, under a parent of
   its own (`/intentic-guard`) so neither the ceiling nor the stall reaches it, restarted with the engine (`always`), and it
   writes the ceiling again on every pass, since an engine or VM restart forgets it. Under the systemd driver (a native
   host's Docker Engine) containers share no parent below system.slice, and the round leaves the host alone. */

const MEMORY_FIRST_MS = 20_000;
const MEMORY_EVERY_MS = 60_000;
// `docker run` may have to pull the image first.
const DOCKER_MS = 120_000;
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

export const GUARD_NAME = "intentic-ci-memory-guard";
// wsl-maintenance.ps1 trims the engine's disk with the same image.
export const GUARD_IMAGE = "alpine:3";
const GUARD_LABEL = "dev.intentic.memory-guard";
// `docker ps --format` for a guard: its state and which settings it runs with.
const GUARD_PS_FORMAT = '{{.State}} {{.Label "dev.intentic.memory-guard"}}';
// Seconds between the guard's readings, and its wait after a kill while the pressure's 10-second average falls.
const GUARD_EVERY_S = 2;
const GUARD_QUIET_S = 60;

/** What the containers together may use on an engine of `engineBytes`, in whole MiB (the kernel keeps pages). Pure. */
export const ceilingBytesFor = (engineBytes: number, config: MemoryConfig): number => {
    const headroom = Math.max((engineBytes * config.headroomPercent) / 100, config.headroomMinGb * GIB);
    return Math.max(0, Math.floor((engineBytes - headroom) / MIB) * MIB);
};

const swapBytesFor = (config: MemoryConfig): number => Math.floor((config.swapGb * GIB) / MIB) * MIB;

/* The guard itself, busybox sh. Each pass: the ceiling written where it differs; the containers' full pressure read;
   past the limit for HOLD seconds straight, one container killed and one line printed,
   "<time> killed <container id> <bytes> <full %>". Which one: the largest that is not a CI job's and holds at least
   SPARE bytes (a runner sandbox, another sandbox's image builder), since the host's CI comes first; only when none
   does, the largest of all. A CI job's container is one with a process running "tail -f /dev/null", which is how GitHub's
   runner starts every job container (so the guard needs the engine's pid namespace to read it). Any of its processes,
   not the lowest-numbered: omen's pid_max is 99999, CI wraps it within hours, and after a wrap a job's lowest pid is a
   step's. Read that way on 2026-12-09, a 12 GB verify-core passed for a sandbox and was killed ahead of the runner
   sandbox beside it. A group that
   is not one container (`buildx`, every builder together) gives up its largest member, not all of them. ROUNDS ends
   it after that many passes, and CGROUP and PROC move it off the real trees: the tests'. */
export const GUARD_SCRIPT = String.raw`d=$CGROUP
[ -n "$d" ] || d=/sys/fs/cgroup/docker
[ -n "$PROC" ] || PROC=/proc
[ -n "$ROUNDS" ] || ROUNDS=0
[ -n "$SPARE" ] || SPARE=1073741824
is_job() {
  [ -f "$1/cgroup.procs" ] || return 1
  while read -r p; do
    [ "$(tr '\0' ' ' < "$PROC/$p/cmdline" 2>/dev/null)" = "tail -f /dev/null " ] && return 0
  done < "$1/cgroup.procs"
  return 1
}
largest() {
  pick=
  most=0
  for c in "$1"/*; do
    [ -f "$c/memory.current" ] || continue
    m=$(cat "$c/memory.current")
    [ "$m" -ge "$2" ] && [ "$m" -gt "$most" ] || continue
    if [ "$3" != all ] && is_job "$c"; then continue; fi
    most=$m
    pick=$c
  done
}
over=0
n=0
while [ "$ROUNDS" -eq 0 ] || [ "$n" -lt "$ROUNDS" ]; do
  n=$((n + 1))
  if [ -f "$d/memory.max" ]; then
    [ "$(cat "$d/memory.max")" = "$CEILING" ] || echo "$CEILING" > "$d/memory.max"
    if [ -f "$d/memory.swap.max" ] && [ "$(cat "$d/memory.swap.max")" != "$SWAP" ]; then echo "$SWAP" > "$d/memory.swap.max"; fi
    full=$(sed -n 's/^full avg10=\([0-9]*\).*/\1/p' "$d/memory.pressure" 2>/dev/null)
    [ -n "$full" ] || full=0
    if [ "$full" -ge "$LIMIT" ]; then over=$((over + EVERY)); else over=0; fi
    if [ "$full" -ge "$LIMIT" ] && [ "$over" -ge "$HOLD" ]; then
      largest "$d" "$SPARE" others
      [ -n "$pick" ] || largest "$d" 0 all
      victim=$pick
      bytes=$most
      case $(basename "$victim") in
        *[!0-9a-f]*) largest "$victim" 0 all; if [ -n "$pick" ]; then victim=$pick; bytes=$most; fi ;;
      esac
      if [ -n "$victim" ]; then
        echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) killed $(basename "$victim") $bytes $full"
        echo 1 > "$victim/cgroup.kill"
      fi
      over=0
      sleep "$QUIET"
    fi
  fi
  sleep "$EVERY"
done
`;

// The guard's settings, as its environment.
export interface GuardEnv {
    readonly CEILING: string;
    readonly SWAP: string;
    readonly LIMIT: string;
    readonly HOLD: string;
    readonly EVERY: string;
    readonly QUIET: string;
}

/** The guard's settings for an engine of `engineBytes`. Pure. */
export const guardEnv = (engineBytes: number, config: MemoryConfig): GuardEnv => ({
    CEILING: String(ceilingBytesFor(engineBytes, config)),
    SWAP: String(swapBytesFor(config)),
    LIMIT: String(config.pressurePercent),
    HOLD: String(config.pressureSeconds),
    EVERY: String(GUARD_EVERY_S),
    QUIET: String(GUARD_QUIET_S),
});

// Which guard a container is: its script and settings. A guard whose key differs is replaced.
export const guardKey = (env: GuardEnv): string =>
    createHash("sha256").update(GUARD_SCRIPT).update(JSON.stringify(env)).digest("hex").slice(0, 16);

const guardRunArgs = (env: GuardEnv): string[] => [
    "run",
    "--detach",
    "--name",
    GUARD_NAME,
    "--restart=always",
    "--privileged",
    "--cgroupns=host",
    "--pid=host",
    "--cgroup-parent=/intentic-guard",
    "--network=none",
    "--memory=64m",
    // Named, since a host whose default is journald refuses `max-size`.
    "--log-driver=json-file",
    "--log-opt",
    "max-size=1m",
    "--label",
    `${GUARD_LABEL}=${guardKey(env)}`,
    ...Object.entries(env).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
    GUARD_IMAGE,
    "sh",
    "-c",
    GUARD_SCRIPT,
];

export interface GuardKill {
    readonly at: string;
    readonly container: string;
    readonly bytes: number;
    readonly full: number;
}

/** The guard's kill lines in its log, oldest first; anything else it printed (a write it was refused) is left out. Pure. */
export const guardKills = (logs: string): GuardKill[] =>
    logs.split(/\r?\n/u).flatMap((line) => {
        const match = /^(\S+Z) killed (\S+) (\d+) (\d+)$/u.exec(line.trim());
        return match?.[1] === undefined || match[2] === undefined ? [] : [{ at: match[1], container: match[2], bytes: Number(match[3]), full: Number(match[4]) }];
    });

const gib = (bytes: number): string => `${(bytes / GIB).toFixed(1)} GiB`;

export interface GuardState {
    said: string;
    // The time of the last kill relayed to the journal: the guard's log keeps older ones, already said.
    relayedTo: string;
    // The CI jobs' containers at the last look, by full id: "<job> on <runner>". A killed container is gone by the time
    // its kill is relayed (its runner removes it), so the job it was is named from here.
    jobs: ReadonlyMap<string, string>;
}

export const newGuardState = (now: number): GuardState => ({ said: "", relayedTo: new Date(now).toISOString().replace(/\.\d+Z$/u, "Z"), jobs: new Map() });

// One line for what changed: the guard as it now stands, or why the host has none.
const say = (context: FleetContext, state: GuardState, line: string): void => {
    if (line !== state.said) {
        state.said = line;
        context.log(`ci-fleet memory: ${line}`);
    }
};

const docker = async (context: FleetContext, what: string, args: readonly string[]): Promise<string> =>
    answered(what, await context.sys.run("docker", args, { timeoutMs: DOCKER_MS }));

// The guard running with these settings: started when missing, replaced when its settings or script changed.
const keepGuard = async (context: FleetContext, env: GuardEnv): Promise<void> => {
    const listed = await docker(context, "docker ps", ["ps", "--all", "--filter", `name=^/${GUARD_NAME}$`, "--format", GUARD_PS_FORMAT]);
    const [state, key] = listed.trim().split(/\s+/u);
    if (state !== undefined && state !== "" && key === guardKey(env)) {
        if (state !== "running") {
            await docker(context, "starting the memory guard", ["start", GUARD_NAME]);
        }
        return;
    }
    if (state !== undefined && state !== "") {
        await docker(context, "removing the old memory guard", ["rm", "--force", GUARD_NAME]);
    }
    await docker(context, "starting the memory guard", guardRunArgs(env));
};

// What the guard killed since the last look, one journal line each. A CI job's is named, since its job then fails with
// exit 137 and reads as a failure of its code.
const relayKills = async (context: FleetContext, state: GuardState): Promise<void> => {
    // Only scan logs since the last relayed kill (with a small 5 s overlap for 1 s timestamp granularity) rather than
    // re-reading 30 minutes of logs every minute.
    const relayedMs = Date.parse(state.relayedTo);
    const since = Number.isFinite(relayedMs) ? String(Math.max(0, Math.floor(relayedMs / 1000) - 5)) : "30m";
    const kills = guardKills(await docker(context, "the memory guard's log", ["logs", "--since", since, GUARD_NAME])).filter((kill) => kill.at > state.relayedTo);
    for (const kill of kills) {
        const job = state.jobs.get(kill.container);
        const what = job === undefined ? `container ${kill.container.slice(0, 12)}, not a CI job,` : `the CI job ${job} (${kill.container.slice(0, 12)}; it fails with exit 137, not from its code),`;
        context.log(`ci-fleet memory: every process in the containers was waiting on memory (${kill.full}% full pressure) for ${context.config.memory.pressureSeconds}s: killed ${what} at ${gib(kill.bytes)}`);
        state.relayedTo = kill.at;
    }
};

// The CI jobs' containers running now, for the next look's kills. Docker not answering keeps the last list.
// A running job container's runner and job name do not change during its lifetime, so skip discover() + docker
// container inspect whenever all running job container IDs are already known.
const noteJobs = async (context: FleetContext, state: GuardState): Promise<void> => {
    const listed = await context.sys.run("docker", RUNNING_LS_ARGS, { timeoutMs: DOCKER_MS });
    const ids = listed.status === 0 ? jobContainerIds(listed.stdout) : undefined;
    if (ids === undefined) {
        return;
    }
    if (ids.length === 0) {
        state.jobs = new Map();
        return;
    }
    const idSet = new Set(ids);
    const unknown = ids.filter((id) => !state.jobs.has(id));
    if (unknown.length === 0) {
        // Drop exited containers and keep known running ones with zero discover/inspect cost.
        const kept = new Map<string, string>();
        for (const [id, label] of state.jobs) {
            if (idSet.has(id)) {
                kept.set(id, label);
            }
        }
        state.jobs = kept;
        return;
    }
    const [{ runners }, inspected] = await Promise.all([
        context.discover(),
        context.sys.run("docker", ["container", "inspect", "--format", INSPECT_FORMAT, ...unknown], { timeoutMs: DOCKER_MS }),
    ]);
    if (inspected.status === 0) {
        const next = new Map<string, string>();
        for (const [id, label] of state.jobs) {
            if (idSet.has(id)) {
                next.set(id, label);
            }
        }
        const jobOf = new Map(runners.map((runner) => [runner.name, runner.job]));
        for (const container of jobContainersOf(inspected.stdout, runners)) {
            next.set(container.id, `${jobOf.get(container.runner) ?? "(unnamed)"} on ${container.runner}`);
        }
        state.jobs = next;
    }
};

/** One look: read the engine, keep the guard running as configured, relay what it killed. */
export const lookAtGuard = async (context: FleetContext, state: GuardState): Promise<void> => {
    const info = await docker(context, "docker info", ["info", "--format", "{{.MemTotal}} {{.CgroupDriver}}"]);
    const [total, driver] = info.trim().split(/\s+/u);
    const engineBytes = Number(total);
    if (!Number.isFinite(engineBytes) || engineBytes <= 0) {
        throw new Error(`docker info gave no memory total: ${JSON.stringify(info.trim())}`);
    }
    if (driver !== "cgroupfs") {
        say(context, state, `the engine's cgroup driver is ${driver ?? "unknown"}, so its containers share no parent to guard; left alone`);
        return;
    }
    const env = guardEnv(engineBytes, context.config.memory);
    await keepGuard(context, env);
    say(
        context,
        state,
        `guarding the containers: together at most ${gib(Number(env.CEILING))} of the engine's ${gib(engineBytes)} and ${gib(Number(env.SWAP))} of swap; after ${context.config.memory.pressureSeconds}s at ${context.config.memory.pressurePercent}% full memory pressure or more, the largest container that is not a CI job is killed, else the largest CI job`,
    );
    await relayKills(context, state);
    await noteJobs(context, state);
};

export const startMemoryGuard = (context: FleetContext): Rounds => {
    if (!context.config.memory.enabled) {
        // Switched off: no guard left running. The ceiling it wrote stays until the engine restarts.
        void context.sys.run("docker", ["rm", "--force", GUARD_NAME], { timeoutMs: DOCKER_MS });
        return { stop: () => undefined, running: () => false };
    }
    const state = newGuardState(context.sys.now());
    return startRounds("ci-fleet memory", context.log, MEMORY_FIRST_MS, () => MEMORY_EVERY_MS, async () => await lookAtGuard(context, state));
};
