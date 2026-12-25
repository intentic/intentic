import { createVadStreams } from "./speech-vad.js";

/* Where speech is in a long stream, over a detector that calls every loud window speech: a phrase longer than the
   detector is let hold is still told as one, and sound that does not follow on starts afresh where it says it is. */

const WINDOW = 512;
const SECOND = 16_000;
// The most the fake detector ever held of one phrase.
let mostHeld = 0;

// sherpa-onnx's detector as far as speech-vad.ts drives it: a phrase is held from its first loud window to the first
// quiet one, or to a flush.
class FakeVad {
    private fed = 0;
    private began: number | undefined;
    private readonly ready: { readonly start: number; readonly samples: Float32Array }[] = [];
    acceptWaveform(window: Float32Array): void {
        if ((window[0] ?? 0) === 0) {
            this.flush();
        } else {
            this.began ??= this.fed;
        }
        this.fed += window.length;
        mostHeld = Math.max(mostHeld, this.fed - (this.began ?? this.fed));
    }
    flush(): void {
        if (this.began !== undefined) {
            this.ready.push({ start: this.began, samples: new Float32Array(this.fed - this.began) });
            this.began = undefined;
        }
    }
    isEmpty = (): boolean => this.ready.length === 0;
    isDetected = (): boolean => this.began !== undefined;
    front = () => this.ready[0];
    pop = (): void => void this.ready.shift();
    reset(): void {
        this.fed = 0;
        this.began = undefined;
    }
}

const listening = () => {
    void jest.mock("sherpa-onnx-node", () => ({ Vad: FakeVad }));
    mostHeld = 0;
    const streams = createVadStreams();
    streams.open(1, { dir: "/models/vad" });
    return (at: number, windows: number, level = 0.3) => streams.push(1, at, new Float32Array(windows * WINDOW).fill(level));
};

// Unbroken speech past two flushes of the detector (10 s each), in one-second chunks from `at`.
const SPEECH = 24 * 32;

test("speech far longer than the detector may hold is one phrase, open from where it began until it ends", () => {
    const push = listening();
    const at = 1000;
    push(at, 32, 0);
    const from = at + 32 * WINDOW;
    let heard = push(from, 32);
    for (let sent = 32; sent < SPEECH; sent += 32) {
        heard = push(from + sent * WINDOW, 32);
        expect(heard.closed).toEqual([]);
    }
    // It opens a little before the detector noticed it, never before the stream does.
    expect(heard.open).toBeGreaterThanOrEqual(at);
    expect(heard.open).toBeLessThanOrEqual(from);
    expect(mostHeld).toBeLessThan(11 * SECOND);
    const end = from + SPEECH * WINDOW;
    expect(push(end, 1, 0)).toEqual({ heard: end + WINDOW, closed: [[from, end]] });
});

test("sound that does not follow on ends the phrase where it stood, and is counted from where it says it is", () => {
    const push = listening();
    push(0, 4);
    const jumped = push(100_000, 2);
    expect(jumped).toMatchObject({ heard: 100_000 + 2 * WINDOW, closed: [[0, 4 * WINDOW]], open: 100_000 });
    expect(push(100_000 + 2 * WINDOW, 1, 0).closed).toEqual([[100_000, 100_000 + 2 * WINDOW]]);
});

test("chunks of any size are heard whole windows at a time, none of their samples lost", () => {
    const push = listening();
    push(0, 0.5);
    expect(push(256, 0.25).heard).toBe(0);
    expect(push(384, 1).heard).toBe(WINDOW);
    expect(push(896, 0.25, 0)).toEqual({ heard: 1024, closed: [], open: 0 });
});
