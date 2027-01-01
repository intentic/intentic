import { emptyPipe } from "./audio-pipe.js";
import { spawnAs } from "../../../workload/workload-class.js";
import type { ScreenPipe } from "./audio-pulse-screen.js";

/* THE PC'S MICROPHONE (2027-01-01), in a sandbox that runs on an Intentic OS PC: for a call in an app on the owner's
   screen. audio-pulse.ts's server has it as a source of its own, MICROPHONE_SOURCE, and as its default one, so an app
   records it without being told of anything.

   The host makes two FIFOs beside the screen's sound (_hosts/os/capture/capture.c): MICROPHONE_PIPE, 48 kHz 16-bit stereo,
   and one named `-wanted`, which is held open here while a program records. The host opens its microphone for nothing else,
   and only for a sandbox whose owner said yes, which it asks the first time. Until then, and whenever the answer is no,
   silence comes, so a program is never left waiting.

   Who records is read off the source: it runs while a recorder's stream does, and does not for one that is paused, which
   an app keeps for the next call. `module-pipe-source` makes its FIFO itself and takes no other, so a shell carries the
   sound across, not the daemon, whose own work would be heard as gaps. It ends with the daemon, whatever ended that.

   The commands of agents record silence unless they name this source (`audioShellPrefix`), as they play to nobody: a
   script that lists or tries recorders must not ask the owner for the microphone. */

export const MICROPHONE_PIPE = "/run/intentic/screen/microphone";
export const MICROPHONE_SOURCE = "intentic_microphone";

// Holds the host's `wanted` ($1) and carries its microphone ($0) into the source's FIFO ($2), until the input closes.
const CARRY = `[ -p "$1" ] || exit 0
exec 3> "$1"
printf . >&3
cat "$0" > "$2" 3>&- &
cat > /dev/null
kill $!`;

/** The host's microphone into the source's FIFO until the answer is called, which leaves nothing of it there to hear later. */
export const carryMicrophone = (pipe: string, fifo: string): (() => void) => {
    const carrier = spawnAs({ class: "service" }, "/bin/sh", ["-c", CARRY, pipe, `${pipe}-wanted`, fifo], { stdio: ["pipe", "ignore", "ignore"] });
    carrier.on("error", () => undefined);
    carrier.stdin?.on("error", () => undefined);
    carrier.once("exit", () => void emptyPipe(fifo));
    return () => void carrier.stdin?.end();
};

export interface MicrophoneDeps {
    readonly pactl: (...args: string[]) => Promise<string | undefined>;
    readonly carry: (pipe: string, fifo: string) => () => void;
    // The source's own FIFO, made by the server.
    readonly fifo: string;
    // What records while the PC has no microphone to give.
    readonly silence: string;
}

export interface ScreenMicrophone {
    // The source there as long as the host's pipe is, on a server that runs.
    readonly offer: (pipe: ScreenPipe | undefined) => Promise<void>;
    // The microphone wanted of the host while a program records, and no longer.
    readonly recorders: () => Promise<void>;
    // The server is gone, and the source with it.
    readonly forget: () => void;
    // Undefined while there is none to record from.
    readonly recording: () => boolean | undefined;
}

export const createScreenMicrophone = (deps: MicrophoneDeps): ScreenMicrophone => {
    let pipe: ScreenPipe | undefined;
    let module: string | undefined;
    let carrying: { readonly id: string; readonly stop: () => void } | undefined;
    const letGo = (): void => {
        carrying?.stop();
        carrying = undefined;
    };
    const recorders = async (): Promise<void> => {
        if (module === undefined || pipe === undefined) {
            return;
        }
        const sources = (await deps.pactl("list", "short", "sources")) ?? "";
        const runs = sources.split("\n").some((line) => {
            const [, name, , , state] = line.split("\t");
            return name === MICROPHONE_SOURCE && state === "RUNNING";
        });
        if (!runs || carrying?.id !== pipe?.id) {
            letGo();
        }
        // The pipe may have gone while the server was asked.
        if (runs && carrying === undefined && pipe !== undefined) {
            carrying = { id: pipe.id, stop: deps.carry(pipe.path, deps.fifo) };
        }
    };
    return {
        offer: async (now) => {
            pipe = now;
            if (pipe === undefined) {
                letGo();
                const gone = module;
                module = undefined;
                if (gone !== undefined) {
                    // What records goes on with silence, and comes back to the microphone with it.
                    await deps.pactl("unload-module", gone);
                    await deps.pactl("set-default-source", deps.silence);
                }
                return;
            }
            if (module === undefined) {
                module = (
                    await deps.pactl(
                        "load-module",
                        "module-pipe-source",
                        `source_name=${MICROPHONE_SOURCE}`,
                        `file=${deps.fifo}`,
                        "format=s16le",
                        "rate=48000",
                        "channels=2",
                        "source_properties=device.description=Microphone",
                    )
                )?.trim();
                if (module !== undefined) {
                    await deps.pactl("set-default-source", MICROPHONE_SOURCE);
                }
            }
            await recorders();
        },
        recorders,
        forget: () => {
            letGo();
            module = undefined;
        },
        recording: () => (module === undefined ? undefined : carrying !== undefined),
    };
};
