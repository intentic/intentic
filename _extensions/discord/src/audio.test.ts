import { createSpeechQueue, createTranscriber, createUpsampler, DISCORD_FRAME_BYTES, discordFramesOf, type Speak, type Transcribe } from "./audio.js";

// 48kHz stereo s16le frames of a constant sample value.
const stereoFrames = (frames: number, value: number): Buffer => {
    const buffer = Buffer.alloc(frames * 4);
    for (let i = 0; i < frames * 2; i += 1) {
        buffer.writeInt16LE(value, i * 2);
    }
    return buffer;
};

const rethrow = (error: Error): never => {
    throw error;
};

test("the transcriber hears one utterance at a time as 16 kHz mono WAV, drops blanks, and returns the lines in speech order", async () => {
    const outputs = ["second utterance", "  ", "first utterance"];
    let active = 0;
    let maxActive = 0;
    const transcribe: Transcribe = async (wav) => {
        // Six 48 kHz stereo frames become two mono samples after the 44-byte header.
        expect([wav.toString("ascii", 0, 4), wav.readUInt32LE(24), wav.readUInt32LE(40), wav.readInt16LE(46)]).toEqual(["RIFF", 16_000, 4, 1000]);
        active += 1;
        maxActive = Math.max(maxActive, active);
        await Promise.resolve();
        active -= 1;
        // SAFETY: three utterances are pushed below, one per output.
        return outputs.shift() as string;
    };
    const startedAt = 1_000_000;
    const live: { sorted: number; line: string; heard: boolean }[] = [];
    const transcriber = createTranscriber(transcribe, "pl", startedAt, async (sorted, line, heard) => void live.push({ sorted: sorted.length, line, heard }), rethrow);
    // Pushed out of speech order (utterance ends don't arrive chronologically): flush sorts by start.
    transcriber.push("bob", startedAt + 65_000, stereoFrames(6, 1000));
    transcriber.push("alice", startedAt + 30_000, stereoFrames(6, 1000));
    transcriber.push("alice", startedAt + 5_000, stereoFrames(6, 1000));
    // The bot's own words: one line however they were broken up, and never counted as heard.
    transcriber.record("intentic", startedAt + 70_000, "Yes,\n  it finished. ");
    const lines = await transcriber.flush();
    expect(maxActive).toBe(1);
    expect(lines.map(({ line }) => line)).toEqual(["[00:05] alice: first utterance", "[01:05] bob: second utterance", "[01:10] intentic: Yes, it finished."]);
    expect(transcriber.transcribed()).toBe(2);
    expect(live).toEqual([
        { sorted: 1, line: "[01:05] bob: second utterance", heard: true },
        { sorted: 2, line: "[00:05] alice: first utterance", heard: true },
        { sorted: 3, line: "[01:10] intentic: Yes, it finished.", heard: false },
    ]);
});

/* SPEAKING INTO THE CALL: the daemon's mono s16le at its own rate, to Discord's 48 kHz stereo, chunk by chunk. */

const monoOf = (samples: readonly number[]): Buffer => Buffer.from(Int16Array.from(samples).buffer);

// The left and right sample of every 48 kHz stereo frame.
const framesOf = (stereo: Buffer): [number, number][] =>
    Array.from({ length: stereo.length / 4 }, (_, i) => [stereo.readInt16LE(i * 4), stereo.readInt16LE(i * 4 + 2)]);

const upsampled = (rate: number, chunks: readonly Uint8Array[]): Buffer => {
    const upsampler = createUpsampler(rate);
    return Buffer.concat([...chunks.map((chunk) => upsampler.push(chunk)), upsampler.end()]);
};

test("the upsampler writes each sample to both channels, interpolating between them and holding the last", () => {
    const frames = framesOf(upsampled(24_000, [monoOf([0, 1000, -1000])]));
    expect(frames.map(([left]) => left)).toEqual([0, 500, 1000, 0, -1000, -1000]);
    expect(frames.every(([left, right]) => left === right)).toBe(true);
});

test("a chunk boundary anywhere, a split sample included, changes nothing in what comes out", () => {
    // A tenth of a second at 22.05 kHz, distinct enough that any misplaced byte shows.
    const input = monoOf(Array.from({ length: 2_205 }, (_, i) => Math.round(Math.sin(i / 7) * 9_000)));
    const whole = upsampled(22_050, [input]);
    expect(whole.length).toBe(4_800 * 4);
    for (const cuts of [[1], [2, 3], [101, 102, 1_000, 3_333], [4_409]]) {
        const edges = [0, ...cuts, input.length];
        const chunks = edges.slice(1).map((end, i) => input.subarray(edges[i], end));
        expect(upsampled(22_050, chunks).equals(whole)).toBe(true);
    }
});

test("discordFramesOf hands the player whole 20 ms frames, the last padded with silence", async () => {
    async function* chunks(): AsyncGenerator<Uint8Array> {
        // 30 ms at 24 kHz, in uneven pieces.
        const input = monoOf(Array.from({ length: 720 }, () => 1_200));
        yield input.subarray(0, 333);
        yield input.subarray(333);
    }
    const frames = (await Array.fromAsync(discordFramesOf(chunks(), 24_000))).map((frame) => Buffer.from(frame));
    expect(frames.map((frame) => frame.length)).toEqual([DISCORD_FRAME_BYTES, DISCORD_FRAME_BYTES]);
    // A frame and a half: the second half of the last frame is silence.
    const last = framesOf(frames[1] ?? Buffer.alloc(0)).map(([left]) => left);
    expect([...new Set(last.slice(0, 480)), ...new Set(last.slice(480))]).toEqual([1_200, 0]);
});

/* THE SPEECH QUEUE: one utterance at a time, in order; a stop cuts the one sounding and drops the rest. */

// A speak that sounds at once and lasts until `finish` is called for it, or its signal is aborted.
const heldSpeak = () => {
    const said: string[] = [];
    const finishers = new Map<string, () => void>();
    const speak: Speak = async (text, signal, started) => {
        said.push(text);
        started();
        const { promise, resolve } = Promise.withResolvers<void>();
        finishers.set(text, resolve);
        signal.addEventListener("abort", () => resolve(), { once: true });
        await promise;
    };
    return { speak, said, finish: (text: string) => finishers.get(text)?.() };
};

test("the speech queue says one utterance at a time; stop cuts the one sounding and drops the ones waiting", async () => {
    const held = heldSpeak();
    const queue = createSpeechQueue(held.speak, rethrow);
    const [first, second, third] = [queue.say("one"), queue.say("two"), queue.say("three")];
    expect([first.ahead, second.ahead, third.ahead]).toEqual([0, 1, 2]);
    expect(await first.begun).toEqual({ kind: "speaking" });
    expect(held.said).toEqual(["one"]);
    held.finish("one");
    expect(await second.begun).toEqual({ kind: "speaking" });
    expect(queue.stop()).toBe(2);
    expect(await third.begun).toEqual({ kind: "stopped" });
    // The next utterance is said once the cut one has wound down, and nothing dropped comes back.
    expect(await queue.say("four").begun).toEqual({ kind: "speaking" });
    expect(held.said).toEqual(["one", "two", "four"]);
});

test("an utterance with nothing to say, or one the voice refused, says why it never sounded and holds up nothing", async () => {
    const errors: string[] = [];
    const queue = createSpeechQueue(
        async (text) => {
            if (text === "refused") {
                throw new Error("no speech runtime");
            }
        },
        (error) => void errors.push(error.message),
    );
    const begun = [queue.say("refused").begun, queue.say("```").begun];
    expect(await Promise.all(begun)).toEqual([{ kind: "failed", reason: "no speech runtime" }, { kind: "silent" }]);
    expect(errors).toEqual(["no speech runtime"]);
});
