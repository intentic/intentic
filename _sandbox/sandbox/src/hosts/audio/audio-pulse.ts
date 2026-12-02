import { constants, open } from "node:fs";
import { access, mkdir } from "node:fs/promises";
import { Socket } from "node:net";
import { join } from "node:path";
import { pollUntil } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { Logger } from "pino";
import { probe } from "../../browser/media/display-command.js";
import { opt } from "../../opt.js";
import { spawnAs } from "../../workload/workload-class.js";
import type { AudioBroker, AudioReader } from "./audio-broker.js";
import { pulseSourceName } from "./audio-listing.js";

/* THE OWNER'S COMPUTERS AS PULSEAUDIO SOURCES (2026-12-01): any program in the sandbox records `rog.output` (or
   `rog.mic`, one device's `rog.mic.<endpoint>` / `rog.output.<endpoint>`, `rog.app-4120`) like a microphone, with no
   setup: `parecord -d rog.output`, ffmpeg's `-f pulse -i
   rog.output`, a browser's getUserMedia. One PulseAudio server of its own, on /run/intentic/audio/pulse.sock (apart from
   the displays' one in the cast directory, cast-audio.ts), runs only while at least one source is granted; every agent
   command gets PULSE_SERVER pointing at it only while it runs (audioShellPrefix, agent-terminals.ts).

   Each granted source is a `module-pipe-source` reading a FIFO the daemon writes 48 kHz stereo into. Measured on
   PulseAudio 17: a pipe source nobody writes gives a recorder nothing at all (it waits, zero bytes), and one written in
   real time gives it exactly what was written. So nothing is captured on the computer until something here records: the
   source's recorders are polled every second (`pactl list short source-outputs`), the first one takes a broker reader
   that writes the sound in (silence filled, so it runs in real time), and once none has recorded for LINGER_MS the
   reader closes, which closes the computer's stream. The default source is a null source that hears nothing, so a
   program recording "the microphone" without naming one never reaches a computer. */

export const AUDIO_DIR = "/run/intentic/audio";
const PULSEAUDIO = "/usr/bin/pulseaudio";
const PACTL = "/usr/bin/pactl";
const SILENT_SOURCE = "intentic_silence";
const DISCARD_SINK = "intentic_discard";

// How often the granted sources are read again, and how often the recorders are.
const SOURCES_PASS_MS = 15_000;
export const RECORDERS_PASS_MS = 1_000;
// A source nobody has recorded for this long lets its reader go: under two seconds with the pass above.
export const LINGER_MS = 1_000;
// A reader that ended by itself (the switch went off, the computer went away) is not opened again before this.
export const REOPEN_AFTER_MS = 5_000;
// A writer more than this far behind drops what it would write, rather than holding sound nobody reads.
const PIPE_BEHIND_BYTES = 1024 * 1024;

const serverOf = (dir: string): string => `unix:${join(dir, "pulse.sock")}`;

// The server's address while it runs, for every agent command; read synchronously as each command line is built.
let runningServer: string | undefined;

/** What goes in front of an agent's command so its programs find the sandbox's audio server: nothing while it is down. */
export const audioShellPrefix = (): string => (runningServer === undefined ? "" : `env PULSE_SERVER=${runningServer} `);

export interface PipeWriter {
    readonly write: (bytes: Uint8Array) => void;
    readonly close: () => void;
}

export interface PulseSeams {
    // Whether PulseAudio is installed here (the browser image pack carries it).
    readonly available: () => Promise<boolean>;
    readonly start: () => Promise<boolean>;
    readonly stop: () => Promise<void>;
    // One pactl call on the server; undefined when it failed.
    readonly pactl: (...args: string[]) => Promise<string | undefined>;
    readonly openPipe: (path: string) => Promise<PipeWriter | undefined>;
}

export interface AudioPulseDeps {
    readonly broker: Pick<AudioBroker, "sources" | "open" | "usePulse">;
    readonly seams: PulseSeams;
    readonly dir: string;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now?: () => number;
}

export interface AudioPulseStatus {
    readonly running: boolean;
    readonly server?: string;
    readonly reason?: string;
    readonly sources: readonly { readonly ref: string; readonly name: string; readonly recording: boolean }[];
}

export interface AudioPulse {
    readonly status: () => AudioPulseStatus;
    // One read of the granted sources: the server and its sources made to match.
    readonly sourcesPass: () => Promise<void>;
    // One read of the recorders: readers taken and let go.
    readonly recordersPass: () => Promise<void>;
    // Both passes on their timers; answers the stop, which ends the server.
    readonly start: () => () => void;
}

interface Offered {
    readonly name: string;
    readonly module: string;
    readonly fifo: string;
}

interface Lease {
    readonly reader: AudioReader;
    readonly pipe: PipeWriter;
    idleSince: number | undefined;
}

interface PulseState {
    readonly deps: AudioPulseDeps;
    readonly now: () => number;
    running: boolean;
    reason: string | undefined;
    readonly offered: Map<string, Offered>;
    // Source name → its index on the server, as `list short sources` last said.
    indices: Map<string, string>;
    readonly leases: Map<string, Lease>;
    readonly reopenAfter: Map<string, number>;
}

const lines = (text: string | undefined): string[][] => (text ?? "").split("\n").filter((line) => line.trim() !== "").map((line) => line.split("\t"));

const refreshIndices = async (state: PulseState): Promise<void> => {
    state.indices = new Map(lines(await state.deps.seams.pactl("list", "short", "sources")).map(([index = "", name = ""]) => [name, index]));
};

const closeLease = (state: PulseState, ref: string): void => {
    const lease = state.leases.get(ref);
    state.leases.delete(ref);
    lease?.reader.close();
    lease?.pipe.close();
};

// The server up with its silent default source and discarding default sink, adopting one an earlier daemon left.
const bringUp = async (state: PulseState): Promise<boolean> => {
    const { seams } = state.deps;
    if (!(await seams.available())) {
        state.reason = "PulseAudio is not in this sandbox's image (the browser pack carries it), so no source is offered.";
        return false;
    }
    if (!(await seams.start())) {
        state.reason = "the sandbox's audio server would not start";
        return false;
    }
    // What an earlier daemon offered is offered afresh: nobody writes into its pipes any more.
    for (const [index = "", name = ""] of lines(await seams.pactl("list", "short", "modules"))) {
        if (name === "module-pipe-source") {
            await seams.pactl("unload-module", index);
        }
    }
    const sources = lines(await seams.pactl("list", "short", "sources")).map(([, name]) => name);
    if (!sources.includes(SILENT_SOURCE)) {
        await seams.pactl("load-module", "module-null-source", `source_name=${SILENT_SOURCE}`, "rate=48000", "channels=2");
    }
    await seams.pactl("set-default-source", SILENT_SOURCE);
    const sinks = lines(await seams.pactl("list", "short", "sinks")).map(([, name]) => name);
    if (!sinks.includes(DISCARD_SINK)) {
        await seams.pactl("load-module", "module-null-sink", `sink_name=${DISCARD_SINK}`, "rate=48000", "channels=2");
    }
    await seams.pactl("set-default-sink", DISCARD_SINK);
    state.running = true;
    state.reason = undefined;
    runningServer = serverOf(state.deps.dir);
    state.deps.broker.usePulse((ref) => state.offered.get(ref)?.name);
    state.deps.logger.info({ server: runningServer }, "audio: the sandbox's audio server is up");
    return true;
};

const bringDown = async (state: PulseState): Promise<void> => {
    for (const ref of state.leases.keys()) {
        closeLease(state, ref);
    }
    state.offered.clear();
    state.running = false;
    runningServer = undefined;
    state.deps.broker.usePulse(undefined);
    await state.deps.seams.stop();
    state.deps.logger.info("audio: no source is granted; the sandbox's audio server is down");
};

const offer = async (state: PulseState, ref: string): Promise<void> => {
    const name = pulseSourceName(ref);
    const fifo = join(state.deps.dir, `${name}.fifo`);
    const module = await state.deps.seams.pactl(
        "load-module",
        "module-pipe-source",
        `source_name=${name}`,
        `file=${fifo}`,
        "format=s16le",
        "rate=48000",
        "channels=2",
        `source_properties=device.description=${name}`,
    );
    if (module !== undefined) {
        state.offered.set(ref, { name, module: module.trim(), fifo });
    }
};

const withdraw = async (state: PulseState, ref: string): Promise<void> => {
    closeLease(state, ref);
    const offered = state.offered.get(ref);
    state.offered.delete(ref);
    if (offered !== undefined) {
        await state.deps.seams.pactl("unload-module", offered.module);
    }
};

const sourcesPass = async (state: PulseState): Promise<void> => {
    const granted = new Set((await state.deps.broker.sources()).filter((source) => source.granted).map((source) => source.ref));
    if (granted.size === 0) {
        if (state.running) {
            await bringDown(state);
        }
        return;
    }
    if (!state.running && !(await bringUp(state))) {
        return;
    }
    for (const ref of state.offered.keys()) {
        if (!granted.has(ref)) {
            await withdraw(state, ref);
        }
    }
    for (const ref of granted) {
        if (!state.offered.has(ref)) {
            await offer(state, ref);
        }
    }
    await refreshIndices(state);
};

// The reader's sound into the source's pipe until it ends; one that ended by itself is not reopened at once.
const pump = async (state: PulseState, ref: string, lease: Lease): Promise<void> => {
    for await (const item of lease.reader) {
        if (item.type === "pcm") {
            lease.pipe.write(new Uint8Array(item.pcm.buffer, item.pcm.byteOffset, item.pcm.byteLength));
        } else if (item.type === "end" && item.reason !== "closed") {
            state.reopenAfter.set(ref, state.now() + REOPEN_AFTER_MS);
            state.deps.logger.info({ ref, reason: item.reason, message: item.message }, "audio: a Pulse source's stream ended");
        }
    }
    if (state.leases.get(ref) === lease) {
        closeLease(state, ref);
    }
};

const take = async (state: PulseState, ref: string, offered: Offered): Promise<void> => {
    const pipe = await state.deps.seams.openPipe(offered.fifo);
    if (pipe === undefined) {
        state.reopenAfter.set(ref, state.now() + REOPEN_AFTER_MS);
        return;
    }
    try {
        const reader = await state.deps.broker.open(ref, { rate: 48_000, channels: 2, silence: "fill", by: { label: `a program recording from the PulseAudio source ${offered.name}` } });
        const lease: Lease = { reader, pipe, idleSince: undefined };
        state.leases.set(ref, lease);
        void pump(state, ref, lease);
    } catch (error) {
        pipe.close();
        state.reopenAfter.set(ref, state.now() + REOPEN_AFTER_MS);
        state.deps.logger.info({ ref, err: errorMessage(error) }, "audio: a Pulse source's recorder could not be served");
    }
};

const recordersPass = async (state: PulseState): Promise<void> => {
    if (!state.running) {
        return;
    }
    const recorded = new Set(lines(await state.deps.seams.pactl("list", "short", "source-outputs")).map(([, source = ""]) => source));
    const now = state.now();
    for (const [ref, offered] of state.offered) {
        const index = state.indices.get(offered.name);
        const recording = index !== undefined && recorded.has(index);
        const lease = state.leases.get(ref);
        if (recording && lease === undefined && (state.reopenAfter.get(ref) ?? 0) <= now) {
            await take(state, ref, offered);
        } else if (recording && lease !== undefined) {
            lease.idleSince = undefined;
        } else if (!recording && lease !== undefined) {
            lease.idleSince ??= now;
            if (now - lease.idleSince >= LINGER_MS) {
                closeLease(state, ref);
            }
        }
    }
};

export const createAudioPulse = (deps: AudioPulseDeps): AudioPulse => {
    const state: PulseState = {
        deps,
        now: deps.now ?? Date.now,
        running: false,
        reason: undefined,
        offered: new Map(),
        indices: new Map(),
        leases: new Map(),
        reopenAfter: new Map(),
    };
    const warn = (what: string) => (error: Error) => deps.logger.warn({ err: error }, `audio: ${what} failed; the next pass tries again`);
    return {
        status: () => ({
            running: state.running,
            ...opt("server", state.running ? serverOf(deps.dir) : undefined),
            ...opt("reason", state.reason),
            sources: [...state.offered].map(([ref, offered]) => ({ ref, name: offered.name, recording: state.leases.has(ref) })),
        }),
        sourcesPass: () => sourcesPass(state),
        recordersPass: () => recordersPass(state),
        start: () => {
            // One pass of each kind at a time: a slow pactl never stacks passes up.
            const single = (pass: () => Promise<void>, what: string): (() => void) => {
                let busy = false;
                return () => {
                    if (!busy) {
                        busy = true;
                        void pass()
                            .catch(warn(what))
                            .finally(() => {
                                busy = false;
                            });
                    }
                };
            };
            const sources = single(() => sourcesPass(state), "reading the granted sources");
            sources();
            const slow = setInterval(sources, SOURCES_PASS_MS);
            const fast = setInterval(single(() => recordersPass(state), "reading the recorders"), RECORDERS_PASS_MS);
            slow.unref();
            fast.unref();
            return () => {
                clearInterval(slow);
                clearInterval(fast);
                if (state.running) {
                    void bringDown(state).catch(warn("stopping the audio server"));
                }
            };
        },
    };
};

// A FIFO opened for writing without blocking (the server holds its read end), as a socket that never blocks the loop.
const openPipe = (path: string): Promise<PipeWriter | undefined> =>
    new Promise((resolve) => {
        open(path, constants.O_WRONLY | constants.O_NONBLOCK, (error, fd) => {
            if (error !== null) {
                resolve(undefined);
                return;
            }
            const socket = new Socket({ fd, readable: false, writable: true });
            socket.on("error", () => socket.destroy());
            resolve({
                write: (bytes) => {
                    if (!socket.destroyed && socket.writableLength < PIPE_BEHIND_BYTES) {
                        socket.write(bytes);
                    }
                },
                close: () => socket.destroy(),
            });
        });
    });

const exists = (path: string): Promise<boolean> =>
    access(path).then(
        () => true,
        () => false,
    );

/** The real server: PulseAudio on `<dir>/pulse.sock`, started as cast-audio.ts starts the displays' one. */
export const pulseSeams = (dir: string = AUDIO_DIR): PulseSeams => {
    const server = serverOf(dir);
    const pactl = (...args: string[]): Promise<string | undefined> => probe([PACTL, "--server", server, ...args]);
    const answers = async (): Promise<boolean> => (await pactl("info")) !== undefined;
    return {
        available: async () => (await exists(PULSEAUDIO)) && (await exists(PACTL)),
        start: async () => {
            if (await answers()) {
                return true;
            }
            await mkdir(dir, { recursive: true, mode: 0o700 });
            // -n: no default script, so nothing reaches for a sound card, D-Bus or X; anonymous auth on a socket only the
            // sandbox's own processes reach; detached, so a daemon restart finds it and offers its sources afresh.
            const child = spawnAs(
                { class: "service" },
                PULSEAUDIO,
                [
                    "--daemonize=no",
                    "-n",
                    "--exit-idle-time=-1",
                    "--use-pid-file=no",
                    "--disable-shm=yes",
                    "--log-target=stderr",
                    "--log-level=error",
                    "-L",
                    `module-native-protocol-unix socket=${join(dir, "pulse.sock")} auth-anonymous=1`,
                ],
                { detached: true, stdio: "ignore", env: { ...process.env, HOME: dir } },
            );
            child.on("error", () => undefined);
            child.unref();
            return pollUntil(answers, { intervalMs: 100, timeoutMs: 5_000 });
        },
        stop: async () => {
            await pactl("exit");
        },
        pactl,
        openPipe,
    };
};
