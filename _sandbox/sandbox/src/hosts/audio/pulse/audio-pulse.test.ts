import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { opt } from "../../../opt.js";
import { brokerHarness, helloOf, packetAt } from "../audio-broker.testing.js";
import { pulseSourceName } from "../audio-listing.js";
import {
    type AudioPulse,
    audioShellPrefix,
    createAudioPulse,
    LINGER_MS,
    type PulseSeams,
    REOPEN_AFTER_MS,
    SCREEN_PIPE,
    SCREEN_SINK,
    type ScreenPipe,
} from "./audio-pulse.js";

// The Pulse sources' lifetime over a fake pactl and the real broker: the server only while a source is granted, a
// broker reader only while something records, let go LINGER_MS after the last recorder leaves.

const DIR = "/run/intentic/audio";

// PulseAudio as pactl answers it: modules loaded, the sources they make, and which sources are being recorded from.
// A module as the fake loads it: what it is, and the source or sink it made.
interface FakeModule {
    name: string;
    args: readonly string[];
    source?: string;
    sink?: string;
}

const fakePulse = () => {
    const modules = new Map<string, FakeModule>();
    const recording = new Set<string>();
    const writes: { readonly path: string; readonly bytes: number }[] = [];
    const closedPipes: string[] = [];
    const defaults: string[] = [];
    let next = 0;
    let up = false;
    let stops = 0;
    // What `pactl subscribe` is saying to, while something follows the server.
    let subscriber: ((line: string) => void) | undefined;
    let subscriptions = 0;
    let screenPipe: ScreenPipe | undefined;
    let screenChanged: (() => void) | undefined;
    const sourceNames = (): string[] => [...modules.values()].flatMap((module) => (module.source === undefined ? [] : [module.source]));
    const indexOf = (name: string): string => String(sourceNames().indexOf(name));
    const arg = (args: readonly string[], key: string): string | undefined => args.find((one) => one.startsWith(`${key}=`))?.slice(key.length + 1);
    const pactl = async (...args: string[]): Promise<string | undefined> => {
        const said = args.join(" ");
        if (said === "list short modules") {
            return [...modules].map(([index, module]) => `${index}\t${module.name}\t`).join("\n");
        }
        if (said === "list short sources") {
            return sourceNames()
                .map((name, index) => `${index}\t${name}\tmodule\ts16le 2ch 48000Hz\tIDLE`)
                .join("\n");
        }
        if (said === "list short sinks") {
            return [...modules.values()].flatMap((module, index) => (module.sink === undefined ? [] : [`${index}\t${module.sink}`])).join("\n");
        }
        if (said === "list short source-outputs") {
            return [...recording].map((name, index) => `${index}\t${indexOf(name)}\t7\tprotocol-native.c\ts16le 2ch 44100Hz`).join("\n");
        }
        if (args[0] === "load-module") {
            next += 1;
            const module: FakeModule = { name: args[1] ?? "", args: args.slice(2) };
            const source = arg(args, "source_name");
            const sink = arg(args, "sink_name");
            if (source !== undefined) {
                module.source = source;
            }
            if (sink !== undefined) {
                module.sink = sink;
            }
            modules.set(String(next), module);
            return `${next}\n`;
        }
        if (args[0] === "unload-module") {
            modules.delete(args[1] ?? "");
            return "";
        }
        if (args[0]?.startsWith("set-default-") === true) {
            defaults.push(said);
            return "";
        }
        return undefined;
    };
    const seams: PulseSeams = {
        available: async () => true,
        screenPipe: async () => screenPipe,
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
        stop: async () => {
            up = false;
            stops += 1;
            modules.clear();
        },
        pactl,
        subscribe: (heard) => {
            subscriber = heard;
            subscriptions += 1;
            return () => {
                subscriber = undefined;
            };
        },
        openPipe: async (path) => ({
            write: (bytes) => writes.push({ path, bytes: bytes.length }),
            close: () => closedPipes.push(path),
        }),
    };
    // A recorder arriving or leaving, as the server says it to whoever subscribed.
    const say = (line: string): void => subscriber?.(line);
    return {
        seams,
        modules,
        recording,
        writes,
        closedPipes,
        defaults,
        sourceNames,
        say,
        isUp: () => up,
        stops: () => stops,
        subscriptions: () => subscriptions,
        followed: () => subscriber !== undefined,
        // The host making (with a new identity each time) or removing the screen's FIFO.
        setScreenPipe: (id: string | undefined) => {
            screenPipe = id === undefined ? undefined : { path: SCREEN_PIPE, id };
        },
        watching: () => screenChanged !== undefined,
        moduleNames: () => [...modules.values()].map((module) => module.name),
        screenSink: () => [...modules.values()].find((module) => module.sink === SCREEN_SINK),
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

const setup = (hears = OUTPUT_ONLY, whileHosts?: (start: () => () => void) => () => void) => {
    const harness = brokerHarness({ hears });
    const pulse = fakePulse();
    let now = 5_000_000;
    const audio: AudioPulse = createAudioPulse({
        broker: harness.broker,
        seams: pulse.seams,
        dir: DIR,
        logger: { info: () => undefined, warn: () => undefined },
        now: () => now,
        ...opt("whileHosts", whileHosts),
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

test("no granted source runs no server and gives agent commands nothing", async () => {
    const { pulse, audio } = setup(NOTHING);
    await audio.sourcesPass();
    expect(pulse.isUp()).toBe(false);
    expect(audioShellPrefix()).toBe("");
    expect(audio.status()).toEqual({ running: false, sources: [] });
});

test("a granted source is offered as a pipe source named for it, with a silent default, and nothing is heard until it is recorded", async () => {
    const { harness, pulse, audio } = setup();
    await audio.sourcesPass();
    expect(pulse.isUp()).toBe(true);
    expect(pulse.sourceNames()).toEqual(["intentic_silence", "rog.output"]);
    expect(pulse.defaults).toEqual(["set-default-source intentic_silence", "set-default-sink intentic_discard"]);
    expect(audioShellPrefix()).toBe(`env PULSE_SERVER=unix:${DIR}/pulse.sock `);
    expect((await harness.broker.sources()).find((source) => source.ref === "rog:output")?.pulseSource).toBe("rog.output");
    await audio.recordersPass();
    expect(harness.remoted.opened).toEqual([]);
    expect(audio.status()).toEqual({
        running: true,
        server: `unix:${DIR}/pulse.sock`,
        sources: [{ ref: "rog:output", name: "rog.output", recording: false }],
    });
});

test("each source's Pulse name is the ref's device and source, one endpoint after a dot and a program after a dash", () => {
    expect(pulseSourceName("rog:output")).toBe("rog.output");
    expect(pulseSourceName("rog:mic")).toBe("rog.mic");
    expect(pulseSourceName("rog:mic:microphone-array-realtek-r-audio-3f2a1c")).toBe("rog.mic.microphone-array-realtek-r-audio-3f2a1c");
    expect(pulseSourceName("my-pc:output:headphones-6ec75a")).toBe("my-pc.output.headphones-6ec75a");
    expect(pulseSourceName("rog:app:4120")).toBe("rog.app-4120");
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
    expect([pulse.isUp(), pulse.stops(), audioShellPrefix()]).toEqual([false, 1, ""]);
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
        expect([pulse.isUp(), pulse.followed(), pulse.subscriptions()]).toEqual([true, true, 1]);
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

test("the screen's pipe brings the server up with a sink on it that keeps its own clock, while the default sink still discards", async () => {
    const { pulse, audio } = setup(NOTHING);
    pulse.setScreenPipe("8:1");
    await audio.screenPass();
    expect(pulse.isUp()).toBe(true);
    expect(pulse.screenSink()?.args).toEqual([
        `sink_name=${SCREEN_SINK}`,
        `file=${SCREEN_PIPE}`,
        "format=s16le",
        "rate=48000",
        "channels=2",
        "use_system_clock_for_timing=yes",
        `sink_properties="device.description=Speakers module-suspend-on-idle.timeout=1"`,
    ]);
    expect(pulse.moduleNames()).toContain("module-suspend-on-idle");
    // Nothing records from the owner: the default source is still the silent one, and agent commands still discard.
    expect(pulse.defaults).toEqual(["set-default-source intentic_silence", "set-default-sink intentic_discard"]);
    expect(audioShellPrefix()).toBe(`env PULSE_SERVER=unix:${DIR}/pulse.sock `);
    expect(audio.status()).toEqual({ running: true, server: `unix:${DIR}/pulse.sock`, sources: [], screenSink: SCREEN_SINK });
    // Looked at again with nothing changed, nothing is loaded twice.
    await audio.screenPass();
    expect(pulse.moduleNames().filter((name) => name === "module-pipe-sink")).toHaveLength(1);
});

test("the pipe gone takes the sink away, and the server with it once no source is granted either", async () => {
    const { harness, pulse, audio } = setup();
    pulse.setScreenPipe("8:1");
    await audio.sourcesPass();
    await audio.screenPass();
    expect(pulse.screenSink()).toMatchObject({ name: "module-pipe-sink" });
    pulse.setScreenPipe(undefined);
    await audio.screenPass();
    expect(pulse.screenSink()).toBeUndefined();
    expect(pulse.moduleNames()).not.toContain("module-suspend-on-idle");
    expect([pulse.isUp(), pulse.sourceNames()]).toEqual([true, ["intentic_silence", "rog.output"]]);
    expect(audio.status().screenSink).toBeUndefined();
    pulse.setScreenPipe("8:2");
    await audio.screenPass();
    harness.setHears(NOTHING);
    await audio.sourcesPass();
    // The last source withdrawn, the screen alone keeps the server up; its pipe gone, the server goes.
    expect([pulse.isUp(), pulse.sourceNames(), pulse.screenSink()?.args[1]]).toEqual([true, ["intentic_silence"], `file=${SCREEN_PIPE}`]);
    pulse.setScreenPipe(undefined);
    await audio.screenPass();
    expect([pulse.isUp(), pulse.stops(), audioShellPrefix()]).toEqual([false, 1, ""]);
});

test("a pipe the host made anew gets the sink again, and the folder changing is what looks", async () => {
    const { pulse, audio } = setup(NOTHING);
    pulse.setScreenPipe("8:1");
    await audio.screenPass();
    const first = [...pulse.modules].find(([, module]) => module.sink === SCREEN_SINK)?.[0];
    pulse.setScreenPipe("8:2");
    await audio.screenPass();
    const second = [...pulse.modules].find(([, module]) => module.sink === SCREEN_SINK)?.[0];
    expect([first, second]).toEqual([expect.any(String), expect.any(String)]);
    expect(second).not.toBe(first);
    expect(pulse.moduleNames().filter((name) => name === "module-pipe-sink")).toHaveLength(1);
    const stop = audio.start();
    expect(pulse.watching()).toBe(true);
    stop();
    expect(pulse.watching()).toBe(false);
});
