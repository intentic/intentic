import { advanceTimersByTimeAsync, waitFor } from "@intentic/testing/bun";
import { brokerHarness, helloOf, packetAt } from "../audio-broker.testing.js";
import {
    type AudioPulse,
    audioShellPrefix,
    createAudioPulse,
    LINGER_MS,
    MICROPHONE_PIPE,
    MICROPHONE_SOURCE,
    type PulseSeams,
    REOPEN_AFTER_MS,
    SCREEN_PIPE,
    SCREEN_SINK,
    type ScreenPipe,
    SURROUND_PIPE,
} from "./audio-pulse.js";

// The Pulse sources' lifetime over a fake pactl and the real broker: the server only while a source is granted, a
// broker reader only while something records, let go LINGER_MS after the last recorder leaves.

const DIR = "/run/intentic/audio";

// PulseAudio as pactl answers it: modules loaded, the sources and sinks they make, and which sources are being recorded.
interface FakeModule {
    readonly name: string;
    readonly args: readonly string[];
    readonly source: string | undefined;
    readonly sink: string | undefined;
}

const fakePulse = () => {
    const modules = new Map<string, FakeModule>();
    const recording = new Set<string>();
    const writes: { readonly path: string; readonly bytes: number }[] = [];
    const closedPipes: string[] = [];
    const defaults: string[] = [];
    let next = 0;
    let up = false;
    // What `pactl subscribe` is saying to, while something follows the server.
    let subscriber: { readonly heard: (line: string) => void; readonly ended: () => void } | undefined;
    let screenPipe: ScreenPipe | undefined;
    let microphonePipe: ScreenPipe | undefined;
    let screenChanged: (() => void) | undefined;
    // Which host pipe's microphone is being carried in now, and into where.
    const carried: string[] = [];
    let pipesOpen = Promise.resolve();
    const named = (key: "source" | "sink"): string[] => [...modules.values()].flatMap((module) => module[key] ?? []);
    const table = (rows: readonly string[]): string => rows.map((row, index) => `${index}\t${row}`).join("\n");
    const arg = (args: readonly string[], key: string): string | undefined => args.find((one) => one.startsWith(`${key}=`))?.slice(key.length + 1);
    const pactl = async (...args: string[]): Promise<string | undefined> => {
        const said = args.join(" ");
        switch (args[0] === "list" ? said : args[0]) {
            case "list short modules":
                return [...modules].map(([index, module]) => `${index}\t${module.name}\t`).join("\n");
            case "list short sources":
                return table(named("source").map((name) => `${name}\tmodule\tformat\t${recording.has(name) ? "RUNNING" : "IDLE"}`));
            case "list short sinks":
                return table(named("sink"));
            case "list short source-outputs":
                return table([...recording].map((name) => String(named("source").indexOf(name))));
            case "load-module":
                next += 1;
                modules.set(String(next), { name: args[1] ?? "", args: args.slice(2), source: arg(args, "source_name"), sink: arg(args, "sink_name") });
                return `${next}\n`;
            case "unload-module":
                modules.delete(args[1] ?? "");
                return "";
            case "set-default-source":
            case "set-default-sink":
                defaults.push(said);
                return "";
            default:
                return undefined;
        }
    };
    const down = (): void => {
        up = false;
        modules.clear();
    };
    const seams: PulseSeams = {
        available: async () => true,
        screenPipe: async () => screenPipe,
        microphonePipe: async () => microphonePipe,
        carryMicrophone: (pipe, fifo) => {
            const one = `${microphonePipe?.id} ${pipe} > ${fifo}`;
            carried.push(one);
            return () => void carried.splice(carried.indexOf(one), 1);
        },
        watchScreen: (changed) => {
            screenChanged = changed;
            return () => {
                screenChanged = undefined;
            };
        },
        start: async () => {
            up = true;
            return true;
        },
        stop: async () => down(),
        pactl,
        subscribe: (heard, ended) => {
            subscriber = { heard, ended };
            return () => {
                subscriber = undefined;
            };
        },
        openPipe: async (path) => {
            await pipesOpen;
            return { write: (bytes) => writes.push({ path, bytes: bytes.length }), close: () => closedPipes.push(path) };
        },
    };
    return {
        seams,
        recording,
        writes,
        closedPipes,
        defaults,
        sourceNames: () => named("source"),
        // No pipe opens before this settles.
        holdPipes: (until: Promise<void>) => {
            pipesOpen = until;
        },
        // A recorder arriving or leaving, as the server says it to whoever subscribed.
        say: (line: string): void => subscriber?.heard(line),
        // The server gone by itself, and whoever followed it told.
        crash: (): void => {
            down();
            subscriber?.ended();
        },
        isUp: () => up,
        followed: () => subscriber !== undefined,
        // The host making (with a new identity each time) or removing the screen's FIFO, its folder saying so.
        setScreenPipe: (id: string | undefined, path = SCREEN_PIPE) => {
            screenPipe = id === undefined ? undefined : { path, id };
            screenChanged?.();
        },
        carried,
        setMicrophonePipe: (id: string | undefined) => {
            microphonePipe = id === undefined ? undefined : { path: MICROPHONE_PIPE, id };
            screenChanged?.();
        },
        screenSinks: () => [...modules].filter(([, module]) => module.sink === SCREEN_SINK).map(([index, { name, args }]) => ({ index, name, args })),
    };
};

const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 20; turn += 1) {
        await Promise.resolve();
    }
};

const NOTHING = { hearOutput: false, hearMic: false };
const OUTPUT_ONLY = { hearOutput: true, hearMic: false };

// Each test's keeper is taken down after it: the server's address is module state, as gpu-run's mode is.
const keepers: { readonly audio: AudioPulse; readonly off: () => void }[] = [];

const setup = (hears = OUTPUT_ONLY, whileHosts: (start: () => () => void) => () => void = (start) => start()) => {
    const harness = brokerHarness({ hears });
    const pulse = fakePulse();
    let now = 5_000_000;
    const audio: AudioPulse = createAudioPulse({
        broker: harness.broker,
        seams: pulse.seams,
        dir: DIR,
        logger: { info: () => undefined, warn: () => undefined },
        now: () => now,
        whileHosts,
    });
    keepers.push({ audio, off: () => harness.setHears(NOTHING) });
    return {
        harness,
        pulse,
        audio,
        advance: (ms: number) => {
            now += ms;
        },
    };
};

afterEach(async () => {
    for (const keeper of keepers.splice(0)) {
        keeper.off();
        await keeper.audio.sourcesPass();
        await keeper.audio.screenPass();
    }
});

test("a granted source is offered as a pipe source named for it, with a silent default, and nothing is heard until it is recorded", async () => {
    const { harness, pulse, audio } = setup();
    await audio.sourcesPass();
    expect(pulse.isUp()).toBe(true);
    expect(pulse.sourceNames()).toEqual(["intentic_silence", "rog.output"]);
    expect(pulse.defaults).toEqual(["set-default-source intentic_silence", "set-default-sink intentic_discard"]);
    expect(audioShellPrefix()).toBe(`env PULSE_SERVER=unix:${DIR}/pulse.sock PULSE_SOURCE=intentic_silence `);
    expect((await harness.broker.sources()).find((source) => source.ref === "rog:output")?.pulseSource).toBe("rog.output");
    await audio.recordersPass();
    expect(harness.remoted.opened).toEqual([]);
    expect(audio.status()).toEqual({
        running: true,
        server: `unix:${DIR}/pulse.sock`,
        sources: [{ ref: "rog:output", name: "rog.output", recording: false }],
    });
});

test("an endpoint remoted lists is offered as a Pulse source of its own, and recording it hears that endpoint alone", async () => {
    const { harness, pulse, audio } = setup({ hearOutput: false, hearMic: true });
    harness.remoted.list([
        { id: "mic", kind: "mic", label: "Microphone", available: true, granted: true, listeners: 0 },
        {
            id: "mic:microphone-array-3f2a1c",
            kind: "mic",
            label: "Microphone Array",
            endpoint: "microphone-array-3f2a1c",
            isDefault: false,
            available: true,
            granted: true,
            listeners: 0,
        },
    ]);
    await audio.sourcesPass();
    expect(pulse.sourceNames()).toEqual(["intentic_silence", "rog.mic", "rog.mic.microphone-array-3f2a1c"]);
    pulse.recording.add("rog.mic.microphone-array-3f2a1c");
    await audio.recordersPass();
    expect((await harness.remoted.openedCount(1)).ask).toMatchObject({ source: "mic:microphone-array-3f2a1c", channels: 2 });
});

test("a recorder takes a broker reader that writes the sound in, and the last recorder leaving lets it go LINGER_MS later", async () => {
    const { harness, pulse, audio, advance } = setup();
    await audio.sourcesPass();
    pulse.recording.add("rog.output");
    await audio.recordersPass();
    const stream = await harness.remoted.openedCount(1);
    expect(stream.ask).toMatchObject({ source: "output", channels: 2 });
    stream.push(helloOf(), packetAt(1, 0));
    await settle();
    // 20 ms at 48 kHz, stereo, 16-bit.
    expect(pulse.writes).toEqual([{ path: `${DIR}/rog.output.fifo`, bytes: 3_840 }]);
    pulse.recording.delete("rog.output");
    await audio.recordersPass();
    expect(stream.aborted()).toBe(false);
    advance(LINGER_MS);
    await audio.recordersPass();
    expect(stream.aborted()).toBe(true);
    expect(pulse.closedPipes).toEqual([`${DIR}/rog.output.fifo`]);
    expect(harness.holds.map((hold) => hold.released)).toEqual([true]);
});

test("a stream that ends by itself is not reopened at once", async () => {
    const { harness, pulse, audio, advance } = setup();
    await audio.sourcesPass();
    pulse.recording.add("rog.output");
    await audio.recordersPass();
    (await harness.remoted.openedCount(1)).push(helloOf(), { type: "end", reason: "revoked" });
    await settle();
    await audio.recordersPass();
    expect(harness.remoted.opened).toHaveLength(1);
    advance(REOPEN_AFTER_MS);
    await audio.recordersPass();
    expect((await harness.remoted.openedCount(2)).ask.source).toBe("output");
});

test("a source no longer granted is withdrawn with its reader, and the server goes once none is", async () => {
    const { harness, pulse, audio } = setup({ hearOutput: true, hearMic: true });
    await audio.sourcesPass();
    pulse.recording.add("rog.mic");
    await audio.recordersPass();
    const mic = await harness.remoted.openedCount(1);
    harness.setHears(OUTPUT_ONLY);
    await audio.sourcesPass();
    expect(pulse.sourceNames()).toEqual(["intentic_silence", "rog.output"]);
    expect(mic.aborted()).toBe(true);
    harness.setHears(NOTHING);
    await audio.sourcesPass();
    expect([pulse.isUp(), audioShellPrefix()]).toEqual([false, ""]);
    expect((await harness.broker.sources()).map((source) => source.pulseSource)).toEqual([undefined, undefined]);
});

// The recorders used to be read every second, a pactl spawned each time; now the server's own events say when to read
// them, and only a lingering reader arms a timer.
test("started, it follows the server's recorder events: one arriving is taken at once, one leaving lets go LINGER_MS on", async () => {
    jest.useFakeTimers();
    const { harness, pulse, audio, advance } = setup();
    const stop = audio.start();
    try {
        await advanceTimersByTimeAsync(0);
        await settle();
        expect([pulse.isUp(), pulse.followed()]).toEqual([true, true]);
        // The sources timer alone: nothing reads the recorders while nothing records.
        expect(jest.getTimerCount()).toBe(1);
        pulse.recording.add("rog.output");
        pulse.say("Event 'new' on source-output #0");
        await settle();
        const stream = await harness.remoted.openedCount(1);
        expect(stream.ask).toMatchObject({ source: "output" });
        pulse.recording.delete("rog.output");
        pulse.say("Event 'remove' on source-output #0");
        await settle();
        expect(stream.aborted()).toBe(false);
        // The pulse's clock and the timers' move together, as the wall clock and the timers do.
        advance(LINGER_MS);
        await advanceTimersByTimeAsync(LINGER_MS);
        await settle();
        expect(stream.aborted()).toBe(true);
        // A line about anything else (a sink, the server) reads nothing.
        pulse.say("Event 'change' on sink #1");
        await settle();
        expect(harness.remoted.opened).toHaveLength(1);
    } finally {
        stop();
        jest.useRealTimers();
    }
    await settle();
    expect(pulse.followed()).toBe(false);
});

// The sources are a computer's listing: with none connected the pass is taken once, at start, and no timer wakes for it;
// a computer connecting is a pass at once and the timer armed, the last one leaving one pass more and the timer gone.
test("started with no computer connected, the sources are read once and nothing is armed until one connects", async () => {
    jest.useFakeTimers();
    let connected: (() => () => void) | undefined;
    let disconnect: (() => void) | undefined;
    const { harness, pulse, audio } = setup(OUTPUT_ONLY, (start) => {
        connected = start;
        return () => disconnect?.();
    });
    const stop = audio.start();
    try {
        await advanceTimersByTimeAsync(0);
        await settle();
        expect([pulse.isUp(), jest.getTimerCount()]).toEqual([true, 0]);
        disconnect = connected?.();
        await settle();
        expect(jest.getTimerCount()).toBe(1);
        harness.setHears(NOTHING);
        disconnect?.();
        disconnect = undefined;
        await settle();
        expect([pulse.isUp(), jest.getTimerCount()]).toEqual([false, 0]);
    } finally {
        stop();
        jest.useRealTimers();
    }
});

test("a server that went away by itself is brought back with its sources and the screen's sink, and is followed again", async () => {
    jest.useFakeTimers();
    const { harness, pulse, audio } = setup(OUTPUT_ONLY, () => () => undefined);
    pulse.setScreenPipe("8:1");
    const stop = audio.start();
    try {
        await settle();
        pulse.recording.add("rog.output");
        pulse.say("Event 'new' on source-output #0");
        await settle();
        const stream = await harness.remoted.openedCount(1);
        pulse.crash();
        expect([stream.aborted(), audio.status().running, audioShellPrefix()]).toEqual([true, false, ""]);
        await advanceTimersByTimeAsync(15_000);
        await settle();
        expect([pulse.isUp(), pulse.sourceNames(), pulse.screenSinks().length]).toEqual([true, ["intentic_silence", "rog.output"], 1]);
        // Its recorder is served again.
        expect((await harness.remoted.openedCount(2)).ask.source).toBe("output");
    } finally {
        stop();
        jest.useRealTimers();
    }
});

test("a source withdrawn while its reader opens is let go, not left captured with nothing to close it", async () => {
    const { harness, pulse, audio } = setup();
    await audio.sourcesPass();
    pulse.recording.add("rog.output");
    const open = Promise.withResolvers<void>();
    pulse.holdPipes(open.promise);
    const taking = audio.recordersPass();
    await settle();
    harness.setHears({ hearOutput: false, hearMic: true });
    await audio.sourcesPass();
    harness.setHears(OUTPUT_ONLY);
    open.resolve();
    await taking;
    expect(harness.broker.streams()).toEqual([]);
    expect(pulse.closedPipes).toContain(`${DIR}/rog.output.fifo`);
});

test("the screen's pipe brings the server up with one sink on it, made again when the host makes the pipe anew, and gone with it", async () => {
    const { harness, pulse, audio } = setup(NOTHING);
    await audio.sourcesPass();
    expect([pulse.isUp(), audioShellPrefix()]).toEqual([false, ""]);
    pulse.setScreenPipe("8:1");
    await audio.screenPass();
    await audio.screenPass();
    const [sink, ...others] = pulse.screenSinks();
    expect(others).toEqual([]);
    expect(sink?.args).toContain(`file=${SCREEN_PIPE}`);
    // Nothing records from the owner: the default source is still the silent one, and agent commands still discard.
    expect(pulse.defaults).toEqual(["set-default-source intentic_silence", "set-default-sink intentic_discard"]);
    expect(audio.status()).toEqual({ running: true, server: `unix:${DIR}/pulse.sock`, sources: [], screenSink: SCREEN_SINK });
    expect(sink?.args).toContain("channels=2");
    pulse.setScreenPipe("8:2", SURROUND_PIPE);
    await audio.screenPass();
    expect(pulse.screenSinks()).toEqual([expect.not.objectContaining({ index: sink?.index })]);
    expect(pulse.screenSinks()[0]?.args).toEqual(expect.arrayContaining([`file=${SURROUND_PIPE}`, "channels=8", "channel_map=surround-71"]));
    // A source granted and withdrawn leaves the sink; the pipe gone takes it, and the server with it.
    harness.setHears(OUTPUT_ONLY);
    await audio.sourcesPass();
    harness.setHears(NOTHING);
    await audio.sourcesPass();
    expect([pulse.isUp(), pulse.sourceNames(), pulse.screenSinks().length]).toEqual([true, ["intentic_silence"], 1]);
    pulse.setScreenPipe(undefined);
    await audio.screenPass();
    expect([pulse.isUp(), audio.status().screenSink, audioShellPrefix()]).toEqual([false, undefined, ""]);
});

test("started, the screen's folder changing is what looks for its pipe, until it is stopped", async () => {
    const { pulse, audio } = setup(NOTHING);
    const stop = audio.start();
    await settle();
    pulse.setScreenPipe("8:1");
    await waitFor(() => expect(pulse.screenSinks()).toHaveLength(1));
    stop();
    await waitFor(() => expect(pulse.isUp()).toBe(false));
});

test("the PC's microphone is the default source while the host offers it, and is carried in only while something records it", async () => {
    const { pulse, audio } = setup(NOTHING);
    const stop = audio.start();
    await settle();
    pulse.setMicrophonePipe("8:1");
    await waitFor(() => expect(pulse.defaults.at(-1)).toBe(`set-default-source ${MICROPHONE_SOURCE}`));
    expect([pulse.sourceNames(), audio.status().microphone]).toEqual([["intentic_silence", MICROPHONE_SOURCE], { name: MICROPHONE_SOURCE, recording: false }]);
    expect(pulse.carried).toEqual([]);
    pulse.recording.add(MICROPHONE_SOURCE);
    pulse.say("Event 'new' on source-output #1");
    const fifo = `${DIR}/${MICROPHONE_SOURCE}.fifo`;
    await waitFor(() => expect(pulse.carried).toEqual([`8:1 ${MICROPHONE_PIPE} > ${fifo}`]));
    expect(audio.status().microphone?.recording).toBe(true);
    // The host's service began anew while a call runs: the call goes on, from the new pipe.
    pulse.setMicrophonePipe("8:2");
    await waitFor(() => expect(pulse.carried).toEqual([`8:2 ${MICROPHONE_PIPE} > ${fifo}`]));
    // A program that holds its stream still, as an app does between two calls, records nothing.
    pulse.recording.delete(MICROPHONE_SOURCE);
    pulse.say("Event 'change' on source-output #1");
    await waitFor(() => expect(pulse.carried).toEqual([]));
    pulse.recording.add(MICROPHONE_SOURCE);
    pulse.say("Event 'change' on source-output #1");
    await waitFor(() => expect(pulse.carried).toHaveLength(1));
    pulse.setMicrophonePipe(undefined);
    await waitFor(() => expect(pulse.isUp()).toBe(false));
    expect([pulse.carried, audio.status().microphone]).toEqual([[], undefined]);
    stop();
});

test("the microphone goes from a server that stays, and the default is silence again", async () => {
    const { pulse, audio } = setup(NOTHING);
    pulse.setScreenPipe("8:1");
    pulse.setMicrophonePipe("8:2");
    await audio.screenPass();
    pulse.recording.add(MICROPHONE_SOURCE);
    await audio.recordersPass();
    expect(pulse.carried).toHaveLength(1);
    pulse.setMicrophonePipe(undefined);
    await audio.screenPass();
    expect([pulse.isUp(), pulse.sourceNames(), pulse.carried]).toEqual([true, ["intentic_silence"], []]);
    expect(pulse.defaults.at(-1)).toBe("set-default-source intentic_silence");
});
