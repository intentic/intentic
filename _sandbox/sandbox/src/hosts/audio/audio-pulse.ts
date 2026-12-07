import { constants, open } from "node:fs";
import { access, mkdir } from "node:fs/promises";
import { Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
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
   server says every recorder that comes and goes (`pactl subscribe`, a `source-output` event), each is a read of the
   recorders (`pactl list short source-outputs`), the first one takes a broker reader that writes the sound in (silence
   filled, so it runs in real time), and once none has recorded for LINGER_MS the reader closes, which closes the
   computer's stream. The recorders used to be polled every second, a pactl spawned each time while any source was
   granted (2026-12-07). The default source is a null source that hears nothing, so a
   program recording "the microphone" without naming one never reaches a computer. */

export const AUDIO_DIR = "/run/intentic/audio";
const PULSEAUDIO = "/usr/bin/pulseaudio";
const PACTL = "/usr/bin/pactl";
const SILENT_SOURCE = "intentic_silence";
const DISCARD_SINK = "intentic_discard";

// How often the granted sources are read again: what the owner grants on a computer reaches remoted's own listing,
// which says nothing when it changes.
const SOURCES_PASS_MS = 15_000;
// A source nobody has recorded for this long lets its reader go, read again at that moment.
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
    // `pactl subscribe` on the server: each line it says (`Event 'new' on source-output #3`) to `heard`, until the
    // answer is called; `ended` hears it stop by itself (the server went away).
    readonly subscribe: (heard: (line: string) => void, ended: () => void) => () => void;
    readonly openPipe: (path: string) => Promise<PipeWriter | undefined>;
}

export interface AudioPulseDeps {
    readonly broker: Pick<AudioBroker, "sources" | "open" | "usePulse">;
    readonly seams: PulseSeams;
    readonly dir: string;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now?: () => number;
    // Runs what it is handed while a computer is connected (hosts/connected/while-hosts.ts): the sources are its listing, so the
    // pass looks on its timer only then. Absent, always (a suite driving the pass by hand).
    readonly whileHosts?: (start: () => () => void) => () => void;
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
    // The sources pass on its timer, the recorders on the server's events; answers the stop, which ends the server.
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

// When the recorders must be read again with no event to say so: a reader left idle lets go LINGER_MS on, and a source
// held back from reopening may be taken once its wait is out. Undefined for neither.
const nextRecordersLook = (state: Pick<PulseState, "leases" | "reopenAfter" | "now">): number | undefined => {
    const now = state.now();
    const lingering = [...state.leases.values()].flatMap((lease) => (lease.idleSince === undefined ? [] : [lease.idleSince + LINGER_MS]));
    const reopening = [...state.reopenAfter.values()].filter((at) => at > now);
    const due = [...lingering, ...reopening];
    return due.length === 0 ? undefined : Math.min(...due);
};

// A recorder coming or going, among everything `pactl subscribe` says.
const RECORDER_EVENT = /\bon source-output\b/u;

// One pass at a time, and a call while one runs is one more pass right after it: an event heard mid-pass may have come
// after the pass read the state.
const serialized = (pass: () => Promise<void>, failed: (error: Error) => void): (() => void) => {
    let busy = false;
    let again = false;
    const run = (): void => {
        if (busy) {
            again = true;
            return;
        }
        busy = true;
        void pass()
            .catch(failed)
            .finally(() => {
                busy = false;
                if (again) {
                    again = false;
                    run();
                }
            });
    };
    return run;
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
            let following: (() => void) | undefined;
            let due: ReturnType<typeof setTimeout> | undefined;
            const recorders = serialized(async () => {
                await recordersPass(state);
                clearTimeout(due);
                const at = nextRecordersLook(state);
                if (at !== undefined) {
                    due = setTimeout(recorders, Math.max(0, at - state.now()));
                    due.unref();
                }
            }, warn("reading the recorders"));
            // The server's events followed while it runs: a recorder arriving is taken at once, not on the next beat.
            const follow = (): void => {
                if (state.running && following === undefined) {
                    following = deps.seams.subscribe(
                        (line) => {
                            if (RECORDER_EVENT.test(line)) {
                                recorders();
                            }
                        },
                        // The server went away under it: the next sources pass brings it back and follows it again.
                        () => {
                            following = undefined;
                        },
                    );
                    recorders();
                } else if (!state.running && following !== undefined) {
                    following();
                    following = undefined;
                    clearTimeout(due);
                }
            };
            const sources = serialized(async () => {
                await sourcesPass(state);
                follow();
            }, warn("reading the granted sources"));
            sources();
            // On a timer only while a computer is connected, whose listing it reads; the last one dropping is one pass
            // more, which finds its sources gone and lets the server go.
            const whileHosts = deps.whileHosts ?? ((start: () => () => void) => start());
            let stopping = false;
            const stopLooking = whileHosts(() => {
                sources();
                // allow(product-polling): what the owner grants on a computer reaches remoted's listing, which pushes nothing; only while a computer is connected.
                const slow = setInterval(sources, SOURCES_PASS_MS);
                slow.unref();
                return () => {
                    clearInterval(slow);
                    if (!stopping) {
                        sources();
                    }
                };
            });
            return () => {
                stopping = true;
                stopLooking();
                clearTimeout(due);
                following?.();
                following = undefined;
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
            // allow(product-polling): a detached PulseAudio starting to answer pushes nothing; one start, bounded at five seconds.
            return pollUntil(answers, { intervalMs: 100, timeoutMs: 5_000 });
        },
        stop: async () => {
            await pactl("exit");
        },
        pactl,
        subscribe: (heard, ended) => {
            const child = spawnAs({ class: "service" }, PACTL, ["--server", server, "subscribe"], { stdio: ["ignore", "pipe", "ignore"] });
            let stopped = false;
            child.on("error", () => undefined);
            if (child.stdout !== null) {
                createInterface({ input: child.stdout }).on("line", heard);
            }
            child.once("exit", () => {
                if (!stopped) {
                    ended();
                }
            });
            return () => {
                stopped = true;
                child.kill();
            };
        },
        openPipe,
    };
};
