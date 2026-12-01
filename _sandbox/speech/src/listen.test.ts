import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import type { VadStream } from "./speech-engine.js";
import type { RecognizerSpec } from "./speech-recognizers.js";
import type { StreamHeard } from "./speech-vad.js";
import type { Speech, SpeechBackground } from "./transcribe.js";
import { createListener, type ListenedSegment, type ListenerError, type ListenerOptions } from "./listen.js";

/* The listener over a fake speech process: a detector that calls any 512-sample window louder than 0.05 RMS speech and
   ends a phrase after half a second below it, and a recognizer that hears a segment as its length. What it pins is how
   long sound is cut into segments, when guesses are made, what ticks do, and what falling behind drops. */

const RATE = 16_000;
// The detector's window. Sound in these tests starts and stops on window edges, so the fake detector marks it exactly.
const W = 512;
const WALL0 = Date.UTC(2026, 11, 1, 12, 0, 0);
const at = (seconds: number): number => Math.round(seconds * RATE);
const wall = (offset: number): string => new Date(WALL0 + offset / 16).toISOString();
// The room the listener keeps around what the detector marked (listen.ts PAD_BEFORE, PAD_AFTER).
const PAD_BEFORE = at(0.4);
const PAD_AFTER = at(0.15);

// The detector's contract (StreamHeard) over energy alone.
const energyDetector = (): Pick<VadStream, "push" | "tick"> => {
    let base: number | undefined;
    let fed = 0;
    let rest = new Float32Array(0);
    let runStart: number | undefined;
    let lastLoud = 0;
    let quiet = 0;
    const step = (window: Float32Array, start: number, closed: [number, number][]): void => {
        const rms = Math.sqrt(window.reduce((sum, value) => sum + value * value, 0) / window.length);
        if (rms > 0.05) {
            runStart ??= start;
            lastLoud = start + window.length;
            quiet = 0;
        } else if (runStart !== undefined) {
            quiet += window.length;
            if (quiet >= RATE / 2) {
                closed.push([runStart, lastLoud]);
                runStart = undefined;
            }
        }
    };
    const push = async (from: number, samples: Float32Array): Promise<StreamHeard> => {
        const closed: [number, number][] = [];
        if (base !== undefined && from !== base + fed + rest.length) {
            if (runStart !== undefined) {
                closed.push([runStart, lastLoud]);
            }
            runStart = undefined;
            base = undefined;
        }
        if (base === undefined) {
            base = from;
            fed = 0;
            rest = new Float32Array(0);
        }
        const pending = new Float32Array(rest.length + samples.length);
        pending.set(rest);
        pending.set(samples, rest.length);
        let offset = 0;
        for (; offset + 512 <= pending.length; offset += 512) {
            step(pending.subarray(offset, offset + 512), base + fed, closed);
            fed += 512;
        }
        rest = pending.slice(offset);
        return runStart === undefined ? { heard: base + fed, closed } : { heard: base + fed, closed, open: runStart };
    };
    return { push, tick: (from, silence) => push(from, new Float32Array(silence)) };
};

interface Heard {
    readonly samples: Float32Array;
    readonly resolve: (text: string) => void;
}

// The listener's seam: the detector above, and a recognizer that answers at once or, while `holding`, when let go.
const fakeBackground = () => {
    const decodes: Heard[] = [];
    const ticks: number[] = [];
    let holding = false;
    let outstanding = 0;
    let idle = true;
    let closed = 0;
    const answer = (samples: Float32Array): string => `${(samples.length / RATE).toFixed(2)} s`;
    const background = unstubbed<SpeechBackground>("speech.background", {
        vad: async () => ({ dir: "/models/vad" }),
        recognizer: async (engine) => ({ engine, dir: `/models/${engine}`, threads: 1 }),
        stream: () => {
            const detector = energyDetector();
            return {
                push: detector.push,
                tick: (from, silence) => {
                    ticks.push(silence);
                    return detector.tick(from, silence);
                },
                close: () => (closed += 1),
            };
        },
        decode: (_spec: RecognizerSpec, samples) => {
            outstanding += 1;
            return new Promise<string>((resolve) => {
                const done = (text: string): void => {
                    outstanding -= 1;
                    resolve(text);
                };
                if (holding) {
                    decodes.push({ samples, resolve: done });
                } else {
                    decodes.push({ samples, resolve: () => {} });
                    done(answer(samples));
                }
            });
        },
        idle: () => idle && outstanding === 0,
    });
    return {
        speech: unstubbed<Speech>("speech", { background }),
        decodes,
        ticks,
        hold: (on: boolean) => {
            holding = on;
        },
        // Lets every held decode go, answering each with its length.
        release: () => {
            for (const held of decodes.splice(0)) {
                held.resolve(answer(held.samples));
            }
        },
        setIdle: (on: boolean) => {
            idle = on;
        },
        closed: () => closed,
    };
};

const listen = (fake: ReturnType<typeof fakeBackground>, options: Partial<ListenerOptions> = {}) => {
    const segments: ListenedSegment[] = [];
    const errors: ListenerError[] = [];
    const listener = createListener(fake.speech, {
        onSegment: (segment) => segments.push(segment),
        onError: (error) => errors.push(error),
        ...options,
    });
    const finals = (): ListenedSegment[] => segments.filter((segment) => segment.final);
    const partials = (): ListenedSegment[] => segments.filter((segment) => !segment.final);
    return { listener, segments, errors, finals, partials };
};

// Sound as a constant level per stretch: [seconds, level] in order.
const sound = (...stretches: (readonly [number, number])[]): Float32Array => {
    const total = stretches.reduce((sum, [seconds]) => sum + at(seconds), 0);
    const out = new Float32Array(total);
    let offset = 0;
    for (const [seconds, level] of stretches) {
        out.fill(level, offset, offset + at(seconds));
        offset += at(seconds);
    }
    return out;
};

// Pushes `samples` in chunks of the given sizes, round and round, each at its wall time and once the last was taken in, as
// a computer's stream arrives; with a tick at the same instant after every third chunk (no time passes, so nothing is
// put in).
const pushChunked = async (listener: ReturnType<typeof createListener>, samples: Float32Array, sizes: readonly number[]): Promise<void> => {
    let offset = 0;
    for (let index = 0; offset < samples.length; index += 1) {
        const chunk = samples.subarray(offset, offset + (sizes[index % sizes.length] ?? W));
        listener.push(chunk, WALL0 + offset / 16);
        offset += chunk.length;
        if (index % 3 === 2) {
            listener.tick(WALL0 + offset / 16);
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
};

const IRREGULAR = [317, 1600, 2048, 80, 4410, 999, 3333];
// Speech boundaries on 512-sample windows, so the fake detector's marks land on them exactly.
const SPEECH_FROM = 30 * 512;
const SPEECH_TO = 92 * 512;

test("a phrase with silence around it, pushed in irregular chunks with ticks, is one final segment timed by the pushes' wall clock", async () => {
    const fake = fakeBackground();
    const { listener, finals, segments, errors } = listen(fake, { language: "pl-PL" });
    const phrase = new Float32Array(at(5));
    phrase.fill(0.3, SPEECH_FROM, SPEECH_TO);
    await pushChunked(listener, phrase, IRREGULAR);
    await waitFor(() => expect(finals()).toHaveLength(1));
    expect(finals()).toEqual([
        {
            type: "segment",
            id: 0,
            final: true,
            start: wall(SPEECH_FROM - PAD_BEFORE),
            end: wall(SPEECH_TO + PAD_AFTER),
            text: `${((SPEECH_TO + PAD_AFTER - (SPEECH_FROM - PAD_BEFORE)) / RATE).toFixed(2)} s`,
            language: "pl",
        },
    ]);
    // Every guess told before it was at the same segment.
    expect(segments.every((segment) => segment.id === 0)).toBe(true);
    expect(errors).toEqual([]);
    // No time passed at any tick, so none put silence in.
    expect(fake.ticks).toEqual([]);
    listener.close();
    expect(fake.closed()).toBe(1);
});

test("a tick closes a phrase when the sound stops, where waiting for the next sound would leave it open", async () => {
    const fake = fakeBackground();
    const { listener, finals } = listen(fake);
    listener.push(sound([(32 * W) / RATE, 0], [(47 * W) / RATE, 0.3]), WALL0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(finals()).toEqual([]);
    // The computer plays nothing: ticks every 250 ms for two seconds.
    for (let ms = 250; ms <= 2000; ms += 250) {
        listener.tick(WALL0 + (79 * W) / 16 + ms);
    }
    await waitFor(() => expect(finals()).toHaveLength(1));
    expect(finals()[0]).toMatchObject({ id: 0, start: wall(32 * W - PAD_BEFORE), end: wall(79 * W + PAD_AFTER) });
    // About a second of silence (32 detector windows) went to the detector, however long the ticks ran.
    expect(fake.ticks.reduce((sum, samples) => sum + samples, 0)).toBe(32 * W);
    listener.close();
});

test("a gap in the pushes' wall clock is silence: the phrase before it closes, and the next is timed from its own push", async () => {
    const fake = fakeBackground();
    const { listener, finals } = listen(fake);
    const second = (32 * W) / RATE;
    listener.push(sound([second, 0], [second, 0.3]), WALL0);
    // Ten seconds later at the computer, the next phrase.
    listener.push(sound([second, 0.3], [second, 0]), WALL0 + 12_000);
    await waitFor(() => expect(finals()).toHaveLength(2));
    // The second starts where its sound did: the room kept before a phrase never reaches back across the gap.
    expect(finals().map(({ id, start, end }) => ({ id, start, end }))).toEqual([
        { id: 0, start: wall(32 * W - PAD_BEFORE), end: wall(64 * W + PAD_AFTER) },
        { id: 1, start: new Date(WALL0 + 12_000).toISOString(), end: new Date(WALL0 + 12_000 + (32 * W) / 16 + 150).toISOString() },
    ]);
    listener.close();
});

test("while a phrase goes on, guesses come at most every 1.5 s of it and only while the process is idle, under the final's id", async () => {
    const fake = fakeBackground();
    const { listener, partials, finals } = listen(fake);
    const speech = sound([0.5, 0], [6, 0.3], [1, 0]);
    for (let offset = 0; offset < speech.length; offset += at(0.1)) {
        listener.push(speech.subarray(offset, offset + at(0.1)), WALL0 + offset / 16);
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await waitFor(() => expect(finals()).toHaveLength(1));
    const guessEnds = partials().map((segment) => Date.parse(segment.end) - WALL0);
    // A 6 s phrase: a guess once 1.2 s of it is heard, then each 1.5 s of sound after the last.
    expect(guessEnds.length).toBe(4);
    for (let index = 1; index < guessEnds.length; index += 1) {
        expect((guessEnds[index] ?? 0) - (guessEnds[index - 1] ?? 0)).toBeGreaterThanOrEqual(1500);
    }
    expect(new Set([...partials(), ...finals()].map((segment) => segment.id))).toEqual(new Set([0]));
    listener.close();

    // A process busy with something else (dictation) gets no guesses at all; the final still comes.
    const busy = fakeBackground();
    busy.setIdle(false);
    const quiet = listen(busy);
    await pushChunked(quiet.listener, speech, [at(0.1)]);
    await waitFor(() => expect(quiet.finals()).toHaveLength(1));
    expect(quiet.partials()).toEqual([]);
    quiet.listener.close();
});

test("speech longer than 25 s is cut at its quietest 100 ms near the cap, and the rest goes on as the next segment", async () => {
    const fake = fakeBackground();
    fake.setIdle(false);
    const { listener, finals } = listen(fake);
    // 40 s of unbroken speech with a softer stretch (still speech) at 22.0–22.3 s.
    const speech = sound([1.024, 0], [20.976, 0.3], [0.3, 0.06], [17.7, 0.3], [1, 0]);
    await pushChunked(listener, speech, [at(0.5)]);
    await waitFor(() => expect(finals()).toHaveLength(2));
    const [first, second] = finals();
    const cut = Date.parse(first?.end ?? "") - WALL0;
    expect(cut).toBeGreaterThanOrEqual(22_000);
    expect(cut).toBeLessThanOrEqual(22_300);
    expect(second?.start).toBe(first?.end);
    expect([first?.id, second?.id]).toEqual([0, 1]);
    // Nothing the recognizer was handed is longer than the cap.
    expect(Math.max(...fake.decodes.map((heard) => heard.samples.length))).toBeLessThanOrEqual(at(25));
    listener.close();
});

test("falling more than 30 s behind drops the oldest unheard speech, tells the gap, and goes on hearing", async () => {
    const fake = fakeBackground();
    fake.hold(true);
    // No guesses: the one decode held is the first phrase's final.
    fake.setIdle(false);
    const { listener, finals, errors } = listen(fake);
    // Six phrases of 249 windows (~8 s), 32 windows (~1 s) apart; the recognizer answers none of them until the end.
    const phrases = Array.from({ length: 6 }, (_, index) => [32 * W + 281 * W * index, 32 * W + 281 * W * index + 249 * W] as const);
    const speech = new Float32Array(32 * W + 281 * W * 6);
    for (const [from, to] of phrases) {
        speech.fill(0.3, from, to);
    }
    await pushChunked(listener, speech, [at(0.5)]);
    const overruns = errors.flatMap((error) => (error.kind === "overrun" ? [error] : []));
    expect(overruns.length).toBe(errors.length);
    expect(overruns.length).toBeGreaterThan(0);
    for (const overrun of overruns) {
        expect(overrun).toMatchObject({ kind: "overrun", recoverable: true, droppedMs: expect.any(Number) });
        expect(Date.parse(overrun.end)).toBeGreaterThan(Date.parse(overrun.start));
    }
    fake.hold(false);
    fake.release();
    await listener.flush();
    const span = ([from, to]: readonly [number, number]) => [wall(from - PAD_BEFORE), wall(to + PAD_AFTER)];
    const heard = finals().map(({ start, end }) => [start, end]);
    // The first phrase was already being heard and is kept, and the last, pushed after the drop, is heard: it went on.
    expect(heard[0]).toEqual(span(phrases[0] ?? [0, 0]));
    expect(heard.at(-1)).toEqual(span(phrases[5] ?? [0, 0]));
    // What was dropped is never heard.
    for (const overrun of overruns) {
        expect(heard.filter(([start = "", end = ""]) => start < overrun.end && end > overrun.start)).toEqual([]);
    }
    expect(heard.length).toBeLessThan(phrases.length);
    listener.close();
});

test("flush hears speech still going on, ended where the pushes end", async () => {
    const fake = fakeBackground();
    fake.setIdle(false);
    const { listener, finals } = listen(fake);
    listener.push(sound([(32 * W) / RATE, 0], [(64 * W) / RATE, 0.3]), WALL0);
    await listener.flush();
    expect(finals().map(({ id, start, end }) => ({ id, start, end }))).toEqual([{ id: 0, start: wall(32 * W - PAD_BEFORE), end: wall(96 * W) }]);
    // A flush with nothing new to hear resolves at once, and a closed listener's too.
    await listener.flush();
    listener.close();
    await listener.flush();
    expect(finals()).toHaveLength(1);
});

test("flush in a listener long started hears the phrase going on though nothing is pushed after it", async () => {
    const fake = fakeBackground();
    fake.setIdle(false);
    const { listener, finals } = listen(fake);
    listener.push(sound([(32 * W) / RATE, 0]), WALL0);
    // Started: the detector and the recognizer in hand, as in a session that has listened a while.
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Speech still going on when the source ends (a switch turned off mid-phrase): no tick or push comes after it.
    listener.push(sound([(64 * W) / RATE, 0.3]), WALL0 + (32 * W) / 16);
    // Left waiting for a push that never comes, this flush never resolves and the suite's hang detector fails the test.
    await listener.flush();
    expect(finals().map(({ id, start, end }) => ({ id, start, end }))).toEqual([{ id: 0, start: wall(32 * W - PAD_BEFORE), end: wall(96 * W) }]);
    listener.close();
});

test("the engine is the language's unless asked for, and a listener that cannot start says so and stops", async () => {
    const asked: string[] = [];
    const fake = fakeBackground();
    const background = fake.speech.background;
    const recording = unstubbed<Speech>("speech", {
        background: {
            ...background,
            recognizer: async (engine, locale) => {
                asked.push(`${engine}:${locale ?? ""}`);
                return background.recognizer(engine, locale);
            },
        },
    });
    const listeners = [{ language: "pl-PL" }, { language: "ja-JP" }, {}, { language: "pl", engine: "whisper" as const }].map((options) =>
        createListener(recording, { onSegment: () => {}, onError: () => {}, ...options }),
    );
    await waitFor(() => expect(asked).toHaveLength(4));
    expect(asked).toEqual(["parakeet:pl-PL", "whisper:ja-JP", "parakeet:", "whisper:pl"]);
    for (const listener of listeners) {
        listener.close();
    }

    const errors: ListenerError[] = [];
    const broken = unstubbed<Speech>("speech", {
        background: { ...background, vad: () => Promise.reject(new Error("speech recognition has no runtime here")) },
    });
    const listener = createListener(broken, { onSegment: () => {}, onError: (error) => errors.push(error) });
    await waitFor(() => expect(errors).toHaveLength(1));
    expect(errors).toEqual([{ kind: "failed", recoverable: false, message: "the listener could not start: speech recognition has no runtime here" }]);
    await listener.flush();
});
