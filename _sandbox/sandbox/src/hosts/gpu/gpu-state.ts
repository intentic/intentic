import { errorMessage } from "@intentic/base/errors";
import { pathExists, queueOnFile, writeFileAtomic } from "@intentic/base/fs";
import type { SandboxSettings, ServedSettings } from "@intentic/sandbox-contract/schemas/settings";
import { opt } from "../../opt.js";
import type { GpuPause } from "./gpu-pause.js";

/* THE HOST GPU, ON REQUEST (2026-11-03). On a Windows PC a GPU sandbox's GPU is the owner's display GPU, shared through
   WSL: /dev/dxg, and the driver's user-mode libraries in /usr/lib/wsl/lib. The engine used to put those libraries on the
   whole container's LD_LIBRARY_PATH, so every process here rendered on that GPU unasked (65 conversations on rog), and
   one hang powered the PC off. Now the engine leaves the path alone (ic engine/rootfs/intentic-engine), this daemon
   takes them off its own environment for anything older (forgetGpuLibraryPath), and a command gets the GPU through
   `gpu-run` (bin/gpu-run), or every agent command does where the owner chose `gpu.shells: "all"`.

   gpu-run is a shell script, so what it must know from the daemon (GPU work paused after a GPU reset, the wall limit,
   the shells mode) is a small `key=value` file this module writes at boot and on every settings write, pause and resume. */

// Where the WSL GPU driver libraries are mounted (the engine's CDI spec, and Docker Desktop's).
export const WSL_GPU_LIBRARY_PATH = "/usr/lib/wsl/lib";
// The variable the engine's spec names that place by, and the entrypoint keeps it in when it takes the path away.
export const GPU_LIBRARY_ENV = "INTENTIC_GPU_LIBRARY_PATH";
export const GPU_RUN_BIN = "/usr/local/bin/gpu-run";
// Read per call, so a test can point it elsewhere; gpu-run reads the same variable.
export const gpuStateFile = (): string => process.env["INTENTIC_GPU_STATE"] ?? "/run/intentic/gpu-state";

const isWslGpuLibraries = (entry: string): boolean => entry.replace(/\/+$/u, "") === WSL_GPU_LIBRARY_PATH;

/** LD_LIBRARY_PATH without the WSL GPU libraries: undefined when nothing else was on it. */
export const withoutGpuLibraries = (value: string | undefined): string | undefined => {
    const kept = (value ?? "").split(":").filter((entry) => entry !== "" && !isWslGpuLibraries(entry));
    return kept.length === 0 ? undefined : kept.join(":");
};

/**
 * Takes the WSL GPU libraries off this process's library path before anything is spawned, keeping where they were for
 * gpu-run (GPU_LIBRARY_ENV). The image's entrypoint already did it for the whole container; this covers a start that
 * skips it (a compose file with its own entrypoint, a dev run). Answers whether it took anything.
 */
export const forgetGpuLibraryPath = (env: NodeJS.ProcessEnv = process.env): boolean => {
    const current = env["LD_LIBRARY_PATH"];
    if (current === undefined || !current.split(":").some(isWslGpuLibraries)) {
        return false;
    }
    env[GPU_LIBRARY_ENV] ??= WSL_GPU_LIBRARY_PATH;
    const kept = withoutGpuLibraries(current);
    if (kept === undefined) {
        delete env["LD_LIBRARY_PATH"];
    } else {
        env["LD_LIBRARY_PATH"] = kept;
    }
    return true;
};

const nodes = () => (process.env["INTENTIC_GPU_DEVICES"] || "/dev/dxg /dev/nvidiactl").split(/\s+/u).filter(Boolean);
const libraries = () => process.env[GPU_LIBRARY_ENV] || WSL_GPU_LIBRARY_PATH;

// Shell construction and guidance read the last observation synchronously. The daemon
// takes the first sample before serving, then refreshes it with the existing GPU watch.
let mounted = new Set<string>();
const present = (path: string, directory = false) => mounted.has(directory ? `${path}/` : path);

/** The first usable node in gpu-run's order, with the library path only a WSL device needs. */
export const gpuDevice = (exists = present) => {
    for (const node of nodes()) {
        const path = node.endsWith("/dxg") ? libraries() : undefined;
        if (exists(node) && (path === undefined || exists(path, true))) {
            return { node, libraries: path };
        }
    }
    return undefined;
};

export const gpuHere = (exists = present): boolean => gpuDevice(exists) !== undefined;

export const refreshGpuDevice = async (): Promise<boolean> => {
    // A trailing slash requires a directory. Keep that result distinct even if
    // the configured library path names a file already observed as a device.
    const paths = [...nodes(), `${libraries()}/`];
    const found = await Promise.all(paths.map(pathExists));
    mounted = new Set(paths.filter((_, index) => found[index]));
    return gpuHere();
};

// One line per key; a value never carries a line break, so gpu-run's `read` takes each whole.
const flat = (text: string): string => text.replaceAll(/[\r\n]+/gu, " ").trim();

// The settings' `gpu` part, with why GPU work is paused while it is.
type GpuNow = ServedSettings["gpu"];

/** The state file's text. */
export const gpuStateText = (gpu: GpuNow): string => [`shells=${gpu.shells}`, `paused=${flat(gpu.pausedFor ?? "")}`, ""].join("\n");

// The shells mode as last read, for the prefix every agent command is built with (agent-terminals.ts), which is built
// synchronously and per command.
let shellsAll = false;

/** Whether the owner gave every agent command the GPU (settings `gpu.shells: "all"`), as last read: a turn is told so. */
export const gpuShellsAll = (): boolean => shellsAll;

/**
 * What goes in front of an agent's command so that it gets the GPU: nothing, unless the owner chose `gpu.shells: "all"`
 * and this sandbox has a GPU. gpu-run's `--if-available` runs the command either way, without the GPU while GPU work is
 * paused, and applies no wall limit: an agent's command has its own.
 */
export const gpuShellPrefix = (here: () => boolean = gpuHere): string => (shellsAll && here() ? `${GPU_RUN_BIN} --if-available -- ` : "");

/** Writes the state file whole (a reader never sees half of one) and remembers the shells mode. Never throws. */
export const writeGpuState = async (gpu: GpuNow, warn: (message: string) => void, path: string = gpuStateFile()): Promise<void> => {
    shellsAll = gpu.shells === "all";
    try {
        // One write after another, so the file ends on what was settled last.
        await queueOnFile(path, () => writeFileAtomic(path, gpuStateText(gpu), 0o644));
    } catch (error) {
        warn(`gpu: the state gpu-run reads could not be written, so it runs as if nothing were paused: ${errorMessage(error)}`);
    }
};

export interface GpuSettingsSource {
    readonly get: () => Promise<SandboxSettings>;
    readonly onSet: (listener: () => void) => () => void;
}

/** Keeps the state file in step from now on: written once now, and again after every settings write, pause and resume. */
export const keepGpuState = (
    settings: GpuSettingsSource,
    pause: Pick<GpuPause, "reason" | "onSet">,
    warn: (message: string) => void,
): (() => void) => {
    let lastText: string | undefined;
    const write = (): void => {
        void Promise.all([settings.get(), pause.reason()]).then(
            ([current, pausedFor]) => {
                const next: GpuNow = { ...current.gpu, ...opt("pausedFor", pausedFor) };
                const text = gpuStateText(next);
                if (text === lastText) {
                    return;
                }
                lastText = text;
                return writeGpuState(next, warn);
            },
            (error: Error) => warn(`gpu: settings could not be read for the GPU state: ${error.message}`),
        );
    };
    write();
    const stops = [settings.onSet(write), pause.onSet(write)];
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};
