import { readFile, rm } from "node:fs/promises";
import { pathExists } from "@intentic/base/fs";
import { pollUntil } from "@intentic/base/async";
import { forkedExec } from "@intentic/base/git";
import type { CapabilityStatus, DockerConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { IntenticLine } from "@intentic/sandbox-contract/events/system-events";
import { packFragment } from "../../image/packs.js";
import type { CapabilityCtx, CapabilityHandler } from "../capability.js";
import { DOCKER_PANEL_KEY } from "../../ports/panel-keys.js";
import { textFile } from "../../store/plain-files/text-file.js";
import { parseJsonOr } from "@intentic/base/json";
import { COMPOSE_MANAGER } from "@intentic/sandbox-run";

// The WSL driver libraries on one command's path, where the entrypoint took them off every other's. The variable is
// hosts/gpu/gpu-state.ts GPU_LIBRARY_ENV, spelled here since capabilities do not import hosts.
const gpuLibraryEnv = (): { env?: Record<string, string> } => {
    const libraries = process.env["INTENTIC_GPU_LIBRARY_PATH"];
    return libraries === undefined ? {} : { env: { LD_LIBRARY_PATH: libraries } };
};

// In-sandbox Docker Engine, dormant and unprivileged until this capability is added. Its fragment is a single
// `--privileged` runtime directive; `apply` starts dockerd as the panel-docker session once privileged, restored on
// boot. No remove: de-privileging live engine state is too destructive to do silently.

// Always present; the engine half is the docker pack, composed only when the base image lacks it.
const DOCKER_DIRECTIVE = `# docker capability: this directive grants dockerd the privileges it needs
# (translated to a --privileged run by the allowlisted rebuild executors).
# intentic:runtime --privileged`;

// Writes daemon.json's nvidia runtime at build time; boot restore starts dockerd without running apply.
const GPU_FRAGMENT = `# docker capability, gpu option: the host's NVIDIA GPUs, passed through to the nested engine.
# The toolkit registers the nvidia runtime with the dockerd that runs INSIDE this container: the outer
# --gpus below only gets the devices as far as this container's own /dev.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \\
    install -m 0755 -d /etc/apt/keyrings \\
    && curl -fsSL --retry 5 --retry-all-errors https://nvidia.github.io/libnvidia-container/gpgkey -o /etc/apt/keyrings/nvidia-container-toolkit.asc \\
    && chmod a+r /etc/apt/keyrings/nvidia-container-toolkit.asc \\
    && curl -fsSL --retry 5 --retry-all-errors https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \\
        -o /tmp/nvidia-container-toolkit.list \\
    && sed 's#deb https://#deb [signed-by=/etc/apt/keyrings/nvidia-container-toolkit.asc] https://#g' \\
        /tmp/nvidia-container-toolkit.list > /etc/apt/sources.list.d/nvidia-container-toolkit.list \\
    && rm -f /tmp/nvidia-container-toolkit.list \\
    && apt-get update && apt-get install -y --no-install-recommends nvidia-container-toolkit
RUN nvidia-ctk runtime configure --runtime=docker
# intentic:runtime --gpus=all`;

// The owner's ask, not a fact about the host; what actually happened is SANDBOX_GPU (gpuState).
const gpuAsked = (config: unknown): boolean => (config as DockerConfig | undefined)?.gpu === "on";

// Where engine options (mirrors, pools) live; dockerd re-reads this on restart, no rebuild needed.
const DAEMON_JSON = "/etc/docker/daemon.json";

// Parses one CIDR into docker's `default-address-pools` shape; carves at /24 (docker's default) unless the pool itself
// is smaller. Undefined for anything that isn't a valid CIDR, so a hand-edited manifest can't take dockerd down.
export const addressPoolOf = (cidr: string | undefined): { base: string; size: number } | undefined => {
    const match = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec((cidr ?? "").trim());
    if (match?.[1] === undefined || match[2] === undefined) {
        return undefined;
    }
    const prefix = Number(match[2]);
    if (prefix < 8 || prefix > 30 || match[1].split(".").some((octet) => Number(octet) > 255)) {
        return undefined;
    }
    return { base: `${match[1]}/${prefix}`, size: Math.max(prefix, 24) };
};

// One field split into entries: commas and whitespace both separate, since people paste this as a list.
const registryList = (value: string | undefined): string[] => (value ?? "").split(/[\s,]+/).filter((entry) => entry !== "");

// Pure merge: config's fields overwrite, a cleared field deletes its key, everything else (including the GPU option's
// runtimes.nvidia, written at build time) is left alone.
export const withEngineSettings = (current: Record<string, unknown>, config: unknown): Record<string, unknown> => {
    const docker = config as DockerConfig | undefined;
    const next = { ...current };
    const insecure = registryList(docker?.insecureRegistries);
    const pool = addressPoolOf(docker?.addressPool);
    const settings: Record<string, unknown> = {
        "registry-mirrors": docker?.registryMirror === undefined || docker.registryMirror === "" ? undefined : [docker.registryMirror],
        "insecure-registries": insecure.length === 0 ? undefined : insecure,
        "default-address-pools": pool === undefined ? undefined : [pool],
    };
    for (const [key, value] of Object.entries(settings)) {
        if (value === undefined) {
            delete next[key];
            continue;
        }
        next[key] = value;
    }
    return next;
};

// Missing, empty or corrupt all read as {}; the merge then writes back a clean file, the only useful response to any of
// the three. A file that exists but cannot be read throws (textFile's read), or the merge would drop what it holds (the
// GPU runtime).
const parseDaemonJson = (raw: string): Record<string, unknown> => {
    const parsed: unknown = parseJsonOr(raw, undefined);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
};

// `docker info` succeeds only when dockerd is up and answering requests.
const dockerUp = async (): Promise<boolean> =>
    forkedExec("docker", ["info"]).then(
        () => true,
        () => false,
    );

// A bare dev run (`pnpm dev` outside the image) may carry no docker CLI, a soft outcome, not an error.
const cliMissing = async (): Promise<boolean> =>
    forkedExec("docker", ["--version"]).then(
        () => false,
        (error) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );

// Bit 16 (CAP_SYS_MODULE) is the sentinel: only --privileged grants it, unlike SYS_ADMIN/SYS_PTRACE which every sandbox
// already has. Hosted VM root holds the full set, so this correctly reads true with no directive.
export const isPrivileged = (procStatus: string): boolean => {
    const hex = /^CapEff:\s*([0-9a-fA-F]+)$/m.exec(procStatus)?.[1];
    return hex !== undefined && (BigInt(`0x${hex}`) & (1n << 16n)) !== 0n;
};
const privileged = async (): Promise<boolean> => isPrivileged(await readFile("/proc/self/status", "utf8").catch(() => ""));

// Docker Compose owns this container (SANDBOX_MANAGER): no rebuild from the editor makes it privileged, only its compose
// file does, so that is what it is told. Read fresh each call, like SANDBOX_GPU.
const composeRun = (): boolean => process.env["SANDBOX_MANAGER"]?.trim() === COMPOSE_MANAGER;

// Intentic OS starts a sandbox that runs on the PC's own kernel without the privilege, and says so here
// (_hosts/ic/src/os/policy.blood WITHHELD_ENV). No rebuild changes that, so none is asked for.
const withheld = (): boolean => process.env["SANDBOX_DOCKER"] === "own-kernel";
const WITHHELD =
    "This sandbox uses this PC's screen and graphics card directly. With Docker as well it would control the whole PC, so Docker is off here. Use it in another sandbox on this PC.";

// What makes the container privileged, said where it is missing.
const notPrivileged = (): string =>
    composeRun()
        ? "Docker Compose runs this sandbox, so add `privileged: true` to its service in the compose file and redeploy it (the Environment entry shows the exact lines). The Docker Engine starts by itself when it comes back."
        : "Rebuild it from the Environment entry; the Docker Engine starts automatically when it restarts.";

// The pid files dockerd and the containerd it runs leave, with the program each one names. /run is on the container's own
// disk, so a container restarted rather than recreated keeps them.
const ENGINE_PID_FILES = [
    { file: "/run/docker.pid", program: "dockerd" },
    { file: "/run/docker/containerd/containerd.pid", program: "containerd" },
] as const;

// Removes each pid file whose process is not the program that wrote it. dockerd only asks whether the pid is alive, and
// pids start over with the container: on 2026-12-31 another process had the old one, dockerd refused to start ("process
// with PID 918 is still running"), and nothing tried again. One a running engine holds stays. Returns what it removed.
export const dropStaleEnginePids = async (
    pidFiles: readonly { readonly file: string; readonly program: string }[] = ENGINE_PID_FILES,
): Promise<string[]> => {
    const dropped: string[] = [];
    for (const { file, program } of pidFiles) {
        const pid = (await readFile(file, "utf8").catch(() => "")).trim();
        if (!/^\d+$/.test(pid)) {
            continue;
        }
        const running = (await readFile(`/proc/${pid}/comm`, "utf8").catch(() => "")).trim();
        if (running !== program) {
            await rm(file, { force: true });
            dropped.push(file);
        }
    }
    return dropped;
};

// What the panel-docker session runs: dockerd, and again whenever it fails or is killed, after 1, 2, 4… up to 64 s. Nothing
// else watches it: until 2026-12-31 one failed start left the sandbox without Docker until somebody came looking. Asked to stop,
// dockerd ends with 0, and so does this.
export const ENGINE_COMMAND = 'w=1; until dockerd; do echo "dockerd ended, starting it again in $w s"; sleep $w; w=$((w < 60 ? w * 2 : w)); done';

// Whether the last start went unanswered for its 30 s: the session stays, so `running` alone would read as starting for good.
let unanswered = false;

// Starts dockerd as the panel-docker session and waits for it to answer; false on timeout (output stays in the panel
// terminal either way, and the session goes on trying).
const startDockerd = async (ctx: CapabilityCtx): Promise<boolean> => {
    const dropped = await dropStaleEnginePids();
    if (dropped.length > 0) {
        ctx.logger.info({ files: dropped }, "docker: removed pid files of an engine that no longer runs");
    }
    await ctx.panels.start(DOCKER_PANEL_KEY, { command: ENGINE_COMMAND, cwd: ctx.workspace.root });
    // allow(product-polling): dockerd signals readiness only to systemd, which this container lacks; bounded to its 30 s start
    unanswered = !(await pollUntil(dockerUp, { intervalMs: 1_000, timeoutMs: 30_000 }));
    if (!unanswered) {
        ctx.logger.info("docker: daemon started");
        return true;
    }
    ctx.logger.warn("docker: dockerd did not become ready within 30s and is tried again, its output is in the panel-docker terminal");
    return false;
};

// Syncs daemon.json to the engine options and restarts dockerd only if that changed something (restarting stops
// whatever's running on it). Best-effort: dockerd not running yet is not a failure, the next start reads the file.
const applyEngineSettings = async (ctx: CapabilityCtx, config: unknown): Promise<string | undefined> => {
    let changed = false;
    // textFile, not ctx.files: that service is scoped to the workspace, and /etc isn't in it. Queued and atomic, so
    // dockerd starting mid-write never reads half a file, and two applies never drop each other's settings.
    await textFile(DAEMON_JSON).update((raw) => {
        const current = parseDaemonJson(raw);
        const next = withEngineSettings(current, config);
        changed = JSON.stringify(next) !== JSON.stringify(current);
        return changed ? `${JSON.stringify(next, null, 4)}\n` : undefined;
    });
    if (!changed) {
        return undefined;
    }
    if (!(await dockerUp())) {
        return "Engine settings saved: they apply when the Docker Engine starts.";
    }
    await ctx.panels.stop(DOCKER_PANEL_KEY);
    return (await startDockerd(ctx))
        ? "Engine settings applied: the Docker Engine restarted, so anything it was running has stopped."
        : "Engine settings saved, but dockerd did not come back within 30s, check the panel-docker terminal.";
};

// SANDBOX_GPU, the runner's answer to the ask, read fresh each call so tests need not fight module order:
//   undefined the container predates the ask (not rebuilt yet)
//   "all" the flag rode; devices should be present
//   "unsupported" the host could not supply a usable GPU (or is hosted); no rebuild fixes it
const gpuState = (): string | undefined => process.env["SANDBOX_GPU"];

// `nvidia-smi -L` lists the GPUs the toolkit injects; it fails exactly when passthrough didn't really happen (a host
// driver/toolkit mismatch, the case every earlier check missed). The engine's nvidia-smi finds the WSL driver
// libraries itself; an older engine's needs them on its own path, since the daemon no longer carries them (2026-11-03,
// hosts/gpu/gpu-state.ts).
const gpuVisible = async (): Promise<boolean> =>
    forkedExec("nvidia-smi", ["-L"], gpuLibraryEnv()).then(
        () => true,
        () => false,
    );

// Per-option status, separate from the engine's own state (up, but a GPU may still be missing). A list, since each
// option names itself; `unsupported` is `error`, not `pending`: no rebuild adds a missing GPU.
export const optionStatuses = async (config: unknown): Promise<CapabilityStatus[]> => {
    if (!gpuAsked(config)) {
        return [];
    }
    if (process.env["SANDBOX_VM"] === "1") {
        return [{ state: "error", detail: "GPU access: unsupported on hosted sandboxes" }];
    }
    const state = gpuState();
    if (state === undefined) {
        return [{ state: "pending", detail: "GPU access: rebuild required" }];
    }
    if (state === "unsupported") {
        return [
            {
                state: "error",
                detail: "GPU access: no usable NVIDIA GPU on this host; check its GPU driver and nvidia-container-toolkit or CDI configuration",
            },
        ];
    }
    return (await gpuVisible()) ? [] : [{ state: "error", detail: "GPU access: passed through but no device answers, check the host's driver" }];
};

// Error beats pending: only one fact fits on the status line.
const worst = (statuses: readonly CapabilityStatus[]): CapabilityStatus | undefined =>
    statuses.find((status) => status.state === "error") ?? statuses[0];

// What a container without the privilege reads as. The graphics card is this entry's too, and comes without Docker: whoever
// added it for the card has what they asked for.
export const unprivilegedStatus = async (config: unknown): Promise<CapabilityStatus> => {
    if (!withheld()) {
        return { state: "pending", detail: "rebuild required" };
    }
    const options = await optionStatuses(config);
    return gpuAsked(config) && options.length === 0
        ? { state: "active", detail: `GPU access only. ${WITHHELD}` }
        : (worst(options) ?? { state: "error", detail: WITHHELD });
};

// Reports each option's status on every path where the engine is up, including one already running, so a switch flip
// gets feedback beyond "already running".
const reportOptions = async function* (config: unknown): AsyncGenerator<IntenticLine> {
    for (const status of await optionStatuses(config)) {
        yield { kind: "log", message: `${status.detail}.` };
    }
};

export const dockerHandler: CapabilityHandler = {
    rename: { refuse: "Docker is part of the sandbox itself, not a connection you name." },
    // Echoes the asks, not their outcomes (those are `optionStatuses`). Engine options echo present/absent, not their
    // value: nothing here is secret, but the form re-reads values from the manifest anyway.
    echo: (config) => {
        const docker = config as DockerConfig | undefined;
        return {
            gpu: gpuAsked(config),
            registryMirror: docker?.registryMirror ?? "",
            insecureRegistries: docker?.insecureRegistries ?? "",
            addressPool: docker?.addressPool ?? "",
        };
    },
    // Only the image family belongs here: the fragment's hash decides whether a rebuild is asked for, and an engine
    // option leaking in would charge one for a value dockerd rereads live.
    fragment: async (config) => {
        const engine = await packFragment("docker");
        const directive = gpuAsked(config) && process.env["SANDBOX_VM"] !== "1" ? `${DOCKER_DIRECTIVE}\n${GPU_FRAGMENT}` : DOCKER_DIRECTIVE;
        return engine === undefined ? directive : `${engine}\n${directive}`;
    },
    async *apply(ctx, id, config) {
        if (await cliMissing()) {
            // /opt/sandbox exists only in a real image, telling a dev run from a core image awaiting rebuild.
            yield (await pathExists("/opt/sandbox"))
                ? {
                      kind: "log" as const,
                      message: `Stored ${id}, this image doesn't carry the Docker Engine yet. Rebuild the sandbox from the Environment entry; the engine installs and starts with the rebuild.`,
                  }
                : { kind: "log" as const, message: `Stored ${id}, no docker CLI in this dev run; the engine starts in a real sandbox container.` };
            return;
        }
        if (await dockerUp()) {
            yield { kind: "log", message: "The Docker Engine is already running." };
            // Runs before the option report: this branch is the one that can change what the options say.
            const engine = await applyEngineSettings(ctx, config);
            if (engine !== undefined) {
                yield { kind: "log", message: engine };
            }
            yield* reportOptions(config);
            return;
        }
        // Unprivileged is a soft outcome: the add still lands in the manifest, and the file outlives this container.
        if (!(await privileged())) {
            await applyEngineSettings(ctx, config);
            if (withheld()) {
                yield { kind: "log", message: `Stored ${id}. ${WITHHELD}` };
                yield* reportOptions(config);
                return;
            }
            yield {
                kind: "log",
                message: `Stored ${id}, this sandbox isn't running privileged yet. ${notPrivileged()}`,
            };
            return;
        }
        await applyEngineSettings(ctx, config);
        yield { kind: "log", message: "Starting the Docker Engine (its output is in the panel-docker terminal)…" };
        if (await startDockerd(ctx)) {
            yield { kind: "log", message: "Docker Engine up, docker and docker compose now work in the workspace." };
            yield* reportOptions(config);
            return;
        }
        yield { kind: "log", message: "dockerd did not become ready within 30s, check the panel-docker terminal." };
    },
    // A hosted GPU ask cannot be granted by rebuilding, even while the engine is still absent. Other option
    // caveats follow the engine state, so they do not hide why Docker itself is unavailable.
    status: async (ctx, _id, config) => {
        if (gpuAsked(config) && process.env["SANDBOX_VM"] === "1") {
            return { state: "error", detail: "GPU access: unsupported on hosted sandboxes" };
        }
        if (await dockerUp()) {
            unanswered = false;
            return worst(await optionStatuses(config)) ?? { state: "active" };
        }
        if (!(await privileged())) {
            return unprivilegedStatus(config);
        }
        if (unanswered) {
            return { state: "error", detail: "The Docker Engine does not start. It is tried again every minute; the panel-docker terminal says why." };
        }
        if (ctx.panels.running(DOCKER_PANEL_KEY)) {
            return { state: "pending", detail: "starting", settling: true };
        }
        return { state: "error", detail: "dockerd not running" };
    },
};

// Boot restore: dockerd dies with the container while the manifest survives on /work; restarts it if a docker
// capability is enabled. Best-effort: a failure lands in the panel-docker terminal and daemon log, never the boot path.
export const startDockerdIfEnabled = async (ctx: CapabilityCtx): Promise<void> => {
    if (!(await ctx.capabilities.list()).some((capability) => capability.kind === "docker")) {
        return;
    }
    if ((await cliMissing()) || (await dockerUp())) {
        return;
    }
    if (!(await privileged())) {
        ctx.logger.warn(`docker: capability enabled but the container is not privileged. ${withheld() ? WITHHELD : notPrivileged()}`);
        return;
    }
    await startDockerd(ctx);
};
