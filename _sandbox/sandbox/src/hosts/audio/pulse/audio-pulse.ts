import { access } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pollUntil, startPeriodic } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { Logger } from "pino";
import { probe } from "../../../browser/media/display-command.js";
import { PULSEAUDIO, soundSocketOf, spawnSoundServer } from "../../../browser/media/sound-server.js";
import { opt } from "../../../opt.js";
import { nudgedPass } from "../../../workload/nudged-pass.js";
import { spawnAs } from "../../../workload/workload-class.js";
import type { AudioBroker, AudioReader } from "../audio-broker.js";
import { openPipe, type PipeWriter } from "./audio-pipe.js";
import { carryMicrophone, createScreenMicrophone, MICROPHONE_PIPE, MICROPHONE_SOURCE, type ScreenMicrophone } from "./audio-pulse-microphone.js";
import { pulseSourceName } from "../audio-listing.js";
import {
    fifoAt,
    loadScreenSink,
    SCREEN_PIPES,
    SCREEN_SINK,
    type ScreenPipe,
    type ScreenSink,
    swapScreenSink,
    unloadScreenSink,
    watchScreenFolder,
} from "./audio-pulse-screen.js";

export type { PipeWriter } from "./audio-pipe.js";
export { MICROPHONE_PIPE, MICROPHONE_SOURCE } from "./audio-pulse-microphone.js";
export { SCREEN_PIPE, SCREEN_SINK, type ScreenPipe, SURROUND_PIPE } from "./audio-pulse-screen.js";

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
   program recording "the microphone" without naming one never reaches a computer.

   SOUND FROM APPS ON THE OWNER'S SCREEN (2026-12-07). While this sandbox may draw on the screen of the computer it runs
   on, the host makes a FIFO for it (audio-pulse-screen.ts says where) and plays whatever raw PCM comes
   through it as one stream named after the sandbox. Nothing here reaches the owner's sound server: the same server runs
   (also while no source is granted) with a `module-pipe-sink` on that FIFO, SCREEN_SINK, 48 kHz 16-bit in stereo or surround, clocked
   by the system clock so it drops what the FIFO cannot take rather than wait for the host. on-screen points the apps it
   starts at it (PULSE_SINK); the default sink stays the discarding one, so an agent's command does not reach the
   owner's speakers by accident. `module-suspend-on-idle` comes and goes with the sink, so an idle sink writes nothing
   after a second and the host's stream ends; a server offering only sources keeps the behaviour above. The pipe is
   looked for whenever its folder changes, with no timer: the host makes the FIFO in that folder, and a sandbox with no
   such folder has no screen to play on. A FIFO made anew (the host's service started again) gets the sink again.
   Nothing about the sink records anything. The microphone of that same computer is another pipe and a source of its own,
   while the host offers one (audio-pulse-microphone.ts). */

export const AUDIO_DIR = "/run/intentic/audio";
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
const serverOf = (dir: string): string => `unix:${soundSocketOf(dir)}`;

// The server's address while it runs, for every agent command; read synchronously as each command line is built.
let runningServer: string | undefined;

/** What goes in front of an agent's command so its programs find the sandbox's audio server: nothing while it is down. They
 * record silence unless they name a source, also while the owner's microphone is the default one. */
export const audioShellPrefix = (): string => (runningServer === undefined ? "" : `env PULSE_SERVER=${runningServer} PULSE_SOURCE=${SILENT_SOURCE} `);

export interface PulseSeams {
    // Whether PulseAudio is installed here (the browser image pack carries it).
    readonly available: () => Promise<boolean>;
    // The screen's FIFO when the host offers one; undefined while this sandbox may not draw (or there is no screen).
    readonly screenPipe: () => Promise<ScreenPipe | undefined>;
    // The FIFO of the computer's microphone beside it, when the host offers one.
    readonly microphonePipe: () => Promise<ScreenPipe | undefined>;
    // `changed` whenever the screen folder changes, until the answer is called.
    readonly watchScreen: (changed: () => void) => () => void;
    readonly start: () => Promise<boolean>;
    readonly stop: () => Promise<void>;
    // One pactl call on the server; undefined when it failed.
    readonly pactl: (...args: string[]) => Promise<string | undefined>;
    // `pactl subscribe` on the server: each line it says (`Event 'new' on source-output #3`) to `heard`, until the
    // answer is called; `ended` hears it stop by itself (the server went away).
    readonly subscribe: (heard: (line: string) => void, ended: () => void) => () => void;
    readonly openPipe: (path: string) => Promise<PipeWriter | undefined>;
    // The host's microphone into that FIFO of the server's, until the answer is called.
    readonly carryMicrophone: (pipe: string, fifo: string) => () => void;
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
    // The sink whose sound plays on the owner's screen, while the host offers one.
    readonly screenSink?: string;
    // The source of the owner's microphone while the host offers it, and whether a program records from it.
    readonly microphone?: { readonly name: string; readonly recording: boolean };
}

export interface AudioPulse {
    readonly status: () => AudioPulseStatus;
    // One read of the granted sources: the server and its sources made to match.
    readonly sourcesPass: () => Promise<void>;
    // One read of the recorders: readers taken and let go.
    readonly recordersPass: () => Promise<void>;
    // One look for the screen's pipe: the screen sink made to match, the server with it.
    readonly screenPass: () => Promise<void>;
    // The sources pass on its timer, the recorders on the server's events, the screen's pipe when its folder changes;
    // answers the stop, which ends the server.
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
    // Whether a source was granted at the last sources pass, the screen's pipe at the last screen pass, and the sink on it.
    wantsSources: boolean;
    screenPipe: ScreenPipe | undefined;
    screen: ScreenSink | undefined;
    microphonePipe: ScreenPipe | undefined;
    readonly microphone: ScreenMicrophone;
    // The passes that bring the server up or down run one after another.
    turn: Promise<void>;
}

const lines = (text: string | undefined): string[][] =>
    (text ?? "")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => line.split("\t"));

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
    // Fetch existing modules, sources, and sinks concurrently (instead of three sequential pactl spawns), then unload
    // stale pipes and load any missing defaults in parallel.
    const [modulesOut, sourcesOut, sinksOut] = await Promise.all([
        seams.pactl("list", "short", "modules"),
        seams.pactl("list", "short", "sources"),
        seams.pactl("list", "short", "sinks"),
    ]);
    const unload = lines(modulesOut)
        .filter(([, name = ""]) => name === "module-pipe-source" || name === "module-pipe-sink" || name === "module-suspend-on-idle")
        .map(([index = ""]) => seams.pactl("unload-module", index));
    const sources = lines(sourcesOut).map(([, name]) => name);
    const sinks = lines(sinksOut).map(([, name]) => name);
    const ensureSource = async (): Promise<void> => {
        if (!sources.includes(SILENT_SOURCE)) {
            await seams.pactl("load-module", "module-null-source", `source_name=${SILENT_SOURCE}`, "rate=48000", "channels=2");
        }
        await seams.pactl("set-default-source", SILENT_SOURCE);
    };
    const ensureSink = async (): Promise<void> => {
        if (!sinks.includes(DISCARD_SINK)) {
            await seams.pactl("load-module", "module-null-sink", `sink_name=${DISCARD_SINK}`, "rate=48000", "channels=2");
        }
        await seams.pactl("set-default-sink", DISCARD_SINK);
    };
    await Promise.all([...unload, ensureSource(), ensureSink()]);
    state.running = true;
    state.reason = undefined;
    runningServer = serverOf(state.deps.dir);
    state.deps.broker.usePulse((ref) => state.offered.get(ref)?.name);
    state.deps.logger.info({ server: runningServer }, "audio: the sandbox's audio server is up");
    return true;
};

// Everything held of a server that is going, or went away by itself.
const forgetServer = (state: PulseState): void => {
    for (const ref of state.leases.keys()) {
        closeLease(state, ref);
    }
    state.offered.clear();
    state.screen = undefined;
    state.microphone.forget();
    state.running = false;
    runningServer = undefined;
    state.deps.broker.usePulse(undefined);
};

const bringDown = async (state: PulseState): Promise<void> => {
    forgetServer(state);
    await state.deps.seams.stop();
    state.deps.logger.info("audio: no source is granted and no screen plays this sandbox's sound; the sandbox's audio server is down");
};

// The server up while a granted source or one of the screen's pipes needs it, and down once neither does: whether it runs now.
const serveAsNeeded = async (state: PulseState): Promise<boolean> => {
    if (!state.wantsSources && state.screenPipe === undefined && state.microphonePipe === undefined) {
        if (state.running) {
            await bringDown(state);
        }
        return false;
    }
    return state.running || (await bringUp(state));
};

const dropScreen = async (state: PulseState): Promise<void> => {
    const screen = state.screen;
    state.screen = undefined;
    if (screen !== undefined && state.running) {
        await unloadScreenSink(state.deps.seams.pactl, screen);
    }
};

const offerScreen = async (state: PulseState): Promise<void> => {
    if (state.screen === undefined && state.screenPipe !== undefined) {
        state.screen = await loadScreenSink(state.deps.seams.pactl, state.screenPipe, state.deps.logger);
    }
};

const screenPass = async (state: PulseState): Promise<void> => {
    const { screenPipe, microphonePipe, pactl } = state.deps.seams;
    [state.screenPipe, state.microphonePipe] = await Promise.all([screenPipe(), microphonePipe()]);
    if (state.screen !== undefined && state.screen.id !== state.screenPipe?.id) {
        if (state.screenPipe === undefined) {
            await dropScreen(state);
        } else {
            state.screen = await swapScreenSink(pactl, state.screen, state.screenPipe, DISCARD_SINK, state.deps.logger);
        }
    }
    if (!(await serveAsNeeded(state))) {
        return;
    }
    await offerScreen(state);
    await state.microphone.offer(state.microphonePipe);
};

// The screen's pipe looked for on its folder's events alone, with no timer: the host makes the FIFO in that folder, and a
// sandbox with no folder has no screen. Answers the stop.
const followScreen = (state: PulseState, passed: () => void, failed: (error: Error) => void): (() => void) => {
    const look = async (): Promise<void> => {
        await inTurn(state, () => screenPass(state));
        passed();
    };
    const screen = nudgedPass(look, { failed });
    screen.start();
    void screen.run().catch(failed);
    const unwatch = state.deps.seams.watchScreen(screen.nudge);
    return () => {
        screen.stop();
        unwatch();
    };
};

// One pass at a time of those that bring the server up or down, in the order asked.
const inTurn = (state: PulseState, pass: () => Promise<void>): Promise<void> => {
    const run = state.turn.then(pass, pass);
    // the caller hears this pass's failure through `run`; the chain only waits for it to end.
    state.turn = run.catch(() => undefined);
    return run;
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
    state.reopenAfter.delete(ref);
    if (offered !== undefined) {
        await state.deps.seams.pactl("unload-module", offered.module);
    }
};

const sourcesPass = async (state: PulseState): Promise<void> => {
    const granted = new Set((await state.deps.broker.sources({ grantedOnly: true })).filter((source) => source.granted).map((source) => source.ref));
    state.wantsSources = granted.size > 0;
    const wasRunning = state.running;
    if (!(await serveAsNeeded(state))) {
        return;
    }
    let changed = !wasRunning;
    const withdrawals = [...state.offered.keys()].filter((ref) => !granted.has(ref)).map((ref) => withdraw(state, ref));
    const offers = [...granted].filter((ref) => !state.offered.has(ref)).map((ref) => offer(state, ref));
    if (withdrawals.length > 0 || offers.length > 0) {
        await Promise.all([...withdrawals, ...offers]);
        changed = true;
    }
    // Skip `pactl list short sources` when nothing changed and indices are already populated (saves one pactl fork
    // every 15 s for the daemon's entire lifetime while an audio source stays granted).
    if (changed || state.indices.size === 0) {
        await refreshIndices(state);
    }
    // A server this pass had to start again has no screen sink yet, nor a microphone.
    await offerScreen(state);
    await state.microphone.offer(state.microphonePipe);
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
        const reader = await state.deps.broker.open(ref, {
            rate: 48_000,
            channels: 2,
            silence: "fill",
            by: { label: `a program recording from the PulseAudio source ${offered.name}` },
        });
        if (state.offered.get(ref) !== offered) {
            // Withdrawn while the reader opened: nothing would ever let this one go, and the computer would stay heard.
            reader.close();
            pipe.close();
            return;
        }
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
    const [outputs] = await Promise.all([state.deps.seams.pactl("list", "short", "source-outputs"), state.microphone.recorders()]);
    const recorded = new Set(lines(outputs).map(([, source = ""]) => source));
    const now = state.now();
    const taking: Promise<void>[] = [];
    for (const [ref, offered] of state.offered) {
        const index = state.indices.get(offered.name);
        const recording = index !== undefined && recorded.has(index);
        const lease = state.leases.get(ref);
        if (recording && lease === undefined && (state.reopenAfter.get(ref) ?? 0) <= now) {
            taking.push(take(state, ref, offered));
        } else if (recording && lease !== undefined) {
            lease.idleSince = undefined;
        } else if (!recording && lease !== undefined) {
            lease.idleSince ??= now;
            if (now - lease.idleSince >= LINGER_MS) {
                closeLease(state, ref);
            }
        }
    }
    if (taking.length > 0) {
        await Promise.all(taking);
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
        wantsSources: false,
        screenPipe: undefined,
        screen: undefined,
        microphonePipe: undefined,
        microphone: createScreenMicrophone({
            pactl: deps.seams.pactl,
            carry: deps.seams.carryMicrophone,
            fifo: join(deps.dir, `${MICROPHONE_SOURCE}.fifo`),
            silence: SILENT_SOURCE,
        }),
        turn: Promise.resolve(),
    };
    const warn = (what: string) => (error: Error) => deps.logger.warn({ err: error }, `audio: ${what} failed; the next pass tries again`);
    const microphoneStatus = (): AudioPulseStatus["microphone"] => {
        const recording = state.microphone.recording();
        return recording === undefined ? undefined : { name: MICROPHONE_SOURCE, recording };
    };
    return {
        status: () => ({
            running: state.running,
            ...opt("server", state.running ? serverOf(deps.dir) : undefined),
            ...opt("reason", state.reason),
            sources: [...state.offered].map(([ref, offered]) => ({ ref, name: offered.name, recording: state.leases.has(ref) })),
            ...opt("screenSink", state.screen === undefined ? undefined : SCREEN_SINK),
            ...opt("microphone", microphoneStatus()),
        }),
        sourcesPass: () => inTurn(state, () => sourcesPass(state)),
        recordersPass: () => recordersPass(state),
        screenPass: () => inTurn(state, () => screenPass(state)),
        start: () => {
            let following: (() => void) | undefined;
            let due: ReturnType<typeof setTimeout> | undefined;
            let back: ReturnType<typeof setTimeout> | undefined;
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
                        // The server went away under it: a sources pass brings it back and follows it again.
                        () => {
                            following = undefined;
                            forgetServer(state);
                            back = setTimeout(sources, SOURCES_PASS_MS);
                            back.unref();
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
                await inTurn(state, () => sourcesPass(state));
                follow();
            }, warn("reading the granted sources"));
            // On a timer only while a computer is connected, whose listing it reads; the last one dropping is one pass
            // more, which finds its sources gone and lets the server go.
            const whileHosts = deps.whileHosts ?? ((start: () => () => void) => start());
            let stopping = false;
            let startedLooking = false;
            const stopLooking = whileHosts(() => {
                startedLooking = true;
                sources();
                // allow(product-polling): what the owner grants on a computer reaches remoted's listing, which pushes nothing; only while a computer is connected.
                const slow = startPeriodic({ everyMs: SOURCES_PASS_MS, run: sources });
                return () => {
                    slow.dispose();
                    if (!stopping) {
                        sources();
                    }
                };
            });
            if (!startedLooking) {
                sources();
            }
            const stopScreen = followScreen(state, follow, warn("looking for the screen's pipes"));
            return () => {
                stopping = true;
                stopLooking();
                stopScreen();
                clearTimeout(due);
                clearTimeout(back);
                following?.();
                following = undefined;
                if (state.running) {
                    void bringDown(state).catch(warn("stopping the audio server"));
                }
            };
        },
    };
};

const exists = (path: string): Promise<boolean> =>
    access(path).then(
        () => true,
        () => false,
    );

/** The real server (browser/media/sound-server.ts), in `dir`. */
export const pulseSeams = (
    dir: string = AUDIO_DIR,
    screenPipes: readonly string[] = SCREEN_PIPES,
    microphone: string = MICROPHONE_PIPE,
): PulseSeams => {
    const server = serverOf(dir);
    const pactl = (...args: string[]): Promise<string | undefined> => probe([PACTL, "--server", server, ...args]);
    const answers = async (): Promise<boolean> => (await pactl("info")) !== undefined;
    return {
        available: async () => {
            const [pa, ctl] = await Promise.all([exists(PULSEAUDIO), exists(PACTL)]);
            return pa && ctl;
        },
        screenPipe: async () => (await Promise.all(screenPipes.map(fifoAt))).find((pipe) => pipe !== undefined),
        microphonePipe: () => fifoAt(microphone),
        watchScreen: (changed) => {
            const stops = [...screenPipes, microphone].map((pipe) => watchScreenFolder(pipe, changed));
            return () => {
                for (const stop of stops) {
                    stop();
                }
            };
        },
        start: async () => {
            if (await answers()) {
                return true;
            }
            const child = await spawnSoundServer(dir);
            child.on("error", () => undefined);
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
        carryMicrophone,
    };
};
