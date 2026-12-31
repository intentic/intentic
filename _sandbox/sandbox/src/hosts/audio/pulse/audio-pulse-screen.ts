import { watch } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import type { Logger } from "pino";

/* THE SCREEN SINK (2026-12-07), audio-pulse.ts's server writing the sound of apps on the owner's screen into the FIFO the
   host reads: Intentic OS's screen service (ic's os/screen/sound.blood), or on a Windows PC the engine's keeper
   (engine/rootfs/intentic-engine, 2026-12-22), which plays it through WSLg. Here: where that FIFO is, how it is told from one made in its
   place, the sink loaded on it and unloaded, and the watch on its folder. When the server loads it, and why the default
   sink stays the discarding one, is audio-pulse.ts's.

   While the owner has Intentic OS's surround on there is a second FIFO beside the first (2026-12-31), of eight channels, and
   it goes first: a game that asks how many speakers there are is told of eight. */

// The FIFO the host reads this sandbox's screen sound from, in a folder it mounts read-only, and the sink that writes into
// it. Intentic OS makes it in the screen folder, which is this sandbox's own there (ic's os/screen/sound.blood `PIPE`); on
// Windows that folder is WSLg's, shared by every sandbox, so the FIFO has one of its own (ic's engine/screen.blood).
export const SCREEN_PIPE = "/run/intentic/screen/sound";
const WINDOWS_SCREEN_PIPE = "/run/intentic/screen-sound/sound";
export const SURROUND_PIPE = "/run/intentic/screen/surround";
// Those there may be, the one to play into first.
export const SCREEN_PIPES: readonly string[] = [SURROUND_PIPE, SCREEN_PIPE, WINDOWS_SCREEN_PIPE];
export const SCREEN_SINK = "intentic_screen";
// An idle screen sink stops writing after this many seconds, so the host's stream ends.
const SCREEN_IDLE_S = 1;

// The screen's FIFO as last seen: its path, and its device and inode, which tell it from one made in its place.
export interface ScreenPipe {
    readonly path: string;
    readonly id: string;
}

// The sink loaded on one FIFO: that FIFO's identity, the sink's module and the suspend-on-idle module beside it.
export interface ScreenSink {
    readonly id: string;
    readonly module: string;
    readonly idle: string | undefined;
}

type Pactl = (...args: string[]) => Promise<string | undefined>;

// The screen sink on the host's FIFO, which the server opens read and write as module-pipe-sink does (the FIFO is
// there already, on a read-only mount, and opens for writing all the same). Undefined when it would not load.
export const loadScreenSink = async (pactl: Pactl, pipe: ScreenPipe, logger: Pick<Logger, "info" | "warn">): Promise<ScreenSink | undefined> => {
    const idle = await pactl("load-module", "module-suspend-on-idle");
    const module = await pactl(
        "load-module",
        "module-pipe-sink",
        `sink_name=${SCREEN_SINK}`,
        `file=${pipe.path}`,
        "format=s16le",
        "rate=48000",
        // Both in the order Intentic OS plays them in (`Layout.map` there).
        ...(basename(pipe.path) === basename(SURROUND_PIPE) ? ["channels=8", "channel_map=surround-71"] : ["channels=2"]),
        "use_system_clock_for_timing=yes",
        `sink_properties="device.description=Speakers module-suspend-on-idle.timeout=${SCREEN_IDLE_S}"`,
    );
    if (module === undefined) {
        if (idle !== undefined) {
            await pactl("unload-module", idle.trim());
        }
        logger.warn({ pipe: pipe.path }, "audio: the screen sink would not load; the next pass tries again");
        return undefined;
    }
    logger.info({ sink: SCREEN_SINK }, "audio: apps on the owner's screen play through the screen sink");
    return { id: pipe.id, module: module.trim(), idle: idle?.trim() };
};

export const unloadScreenSink = async (pactl: Pactl, screen: ScreenSink): Promise<void> => {
    await pactl("unload-module", screen.module);
    if (screen.idle !== undefined) {
        await pactl("unload-module", screen.idle);
    }
};

const rowsOf = async (pactl: Pactl, what: string): Promise<string[][]> =>
    ((await pactl("list", "short", what)) ?? "").split("\n").map((line) => line.split("\t"));

// The sink on another FIFO: what plays waits on the sink `meanwhile`, for PulseAudio ends whatever plays into a sink that
// goes, and most games stay silent from then on.
export const swapScreenSink = async (
    pactl: Pactl,
    screen: ScreenSink,
    pipe: ScreenPipe,
    meanwhile: string,
    logger: Pick<Logger, "info" | "warn">,
): Promise<ScreenSink | undefined> => {
    const [sinks, inputs] = await Promise.all([rowsOf(pactl, "sinks"), rowsOf(pactl, "sink-inputs")]);
    const index = sinks.find(([, name]) => name === SCREEN_SINK)?.[0];
    const playing = inputs.flatMap(([input, sink]) => (input !== undefined && index !== undefined && sink === index ? [input] : []));
    const move = (to: string): Promise<unknown> => Promise.all(playing.map((input) => pactl("move-sink-input", input, to)));
    await move(meanwhile);
    await unloadScreenSink(pactl, screen);
    const after = await loadScreenSink(pactl, pipe, logger);
    if (after !== undefined) {
        await move(SCREEN_SINK);
    }
    return after;
};

// The FIFO at `path` with its identity, or undefined when nothing (or something else) is there.
export const fifoAt = async (path: string): Promise<ScreenPipe | undefined> => {
    try {
        const found = await stat(path, { bigint: true });
        return found.isFIFO() ? { path, id: `${found.dev}:${found.ino}` } : undefined;
    } catch {
        // no screen folder, or no pipe in it, both mean the owner's screen plays nothing of ours.
        return undefined;
    }
};

// `changed` whenever the FIFO comes or goes, until the answer is called: a watch on its folder, where the host makes it.
// Others write there too (each command run into the container leaves its `runc-process…` files), so only its own name is
// heard. A sandbox with no such folder has no screen to play on, and nothing to watch.
export const watchScreenFolder = (pipe: string, changed: () => void): (() => void) => {
    try {
        const watcher = watch(dirname(pipe), (_event, name) => {
            if (name === null || name === basename(pipe)) {
                changed();
            }
        });
        watcher.on("error", () => watcher.close());
        return () => watcher.close();
    } catch {
        // no such folder means no screen here plays this sandbox's sound, so no sound pipe will come.
        return () => undefined;
    }
};
