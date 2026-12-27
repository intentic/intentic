// THE SOUND OF A CALL, made here rather than fetched: soft two-note chimes while one comes in, and a quiet pulse while one
// goes out. A browser plays nothing on a page nobody has touched yet, and the card is there either way. Of the several
// windows a person has open one rings, whichever asked first, and the next if that one closes.

const LOCK = `intentic.calls.ringtone`;

interface Tune {
    /** Each note: when in the bar, in seconds, how high, how long it rings on, how loud. */
    readonly notes: readonly (readonly [at: number, hz: number, lasts: number, gain: number])[];
    readonly bar: number;
}
const INCOMING: Tune = {
    notes: [
        [0, 659.25, 0.9, 0.16],
        [0.16, 880, 1.1, 0.16],
        [0.9, 659.25, 0.9, 0.13],
        [1.06, 987.77, 1.2, 0.13],
    ],
    bar: 3,
};
const OUTGOING: Tune = { notes: [[0, 440, 0.8, 0.045]], bar: 3 };
const HUNG_UP: Tune = {
    notes: [
        [0, 493.88, 0.25, 0.06],
        [0.13, 369.99, 0.35, 0.06],
    ],
    bar: 1,
};

const strike = (context: BaseAudioContext, tune: Tune): void => {
    for (const [at, hz, lasts, gain] of tune.notes) {
        const start = context.currentTime + at + 0.02;
        const volume = context.createGain();
        volume.connect(context.destination);
        volume.gain.setValueAtTime(0, start);
        volume.gain.linearRampToValueAtTime(gain, start + 0.012);
        volume.gain.exponentialRampToValueAtTime(0.0001, start + lasts);
        // A little of the octave above it, fading sooner, is what makes a tone a bell.
        for (const [times, share] of [
            [1, 1],
            [2, 0.22],
        ] as const) {
            const tone = context.createOscillator();
            const part = context.createGain();
            part.gain.value = share;
            tone.frequency.value = hz * times;
            tone.connect(part).connect(volume);
            tone.start(start);
            tone.stop(start + lasts);
        }
    }
};

// One bar of it drawn up whole, which the browser then repeats by itself: on time, in a window it has slowed down too.
const barOf = (tune: Tune, rate: number): Promise<AudioBuffer> => {
    const bar = new OfflineAudioContext(1, Math.ceil(tune.bar * rate), rate);
    strike(bar, tune);
    return bar.startRendering();
};

const play = (tune: Tune): (() => void) => {
    if (!(`AudioContext` in globalThis)) {
        return () => undefined;
    }
    const context = new AudioContext();
    const begin = async (): Promise<void> => {
        const source = new AudioBufferSourceNode(context, { buffer: await barOf(tune, context.sampleRate), loop: true });
        source.connect(context.destination);
        source.start();
    };
    // without it the card still says who calls.
    void begin().catch(() => undefined);
    return () => {
        // refused only when it is closed already.
        void context.close().catch(() => undefined);
    };
};

/** Rings for a call coming in, in one window of this browser at a time, until the answer is called. */
export const ringIn = (): (() => void) => {
    const over = new AbortController();
    let stop: (() => void) | undefined;
    const ring = async (): Promise<void> => {
        stop = play(INCOMING);
        await new Promise<void>((resolve) => over.signal.addEventListener(`abort`, () => resolve(), { once: true }));
    };
    if (navigator.locks === undefined) {
        void ring();
    } else {
        // refused by the abort below, for a window that never got its turn.
        void navigator.locks.request(LOCK, { signal: over.signal }, ring).catch(() => undefined);
    }
    return () => {
        over.abort();
        stop?.();
    };
};

export const ringOut = (): (() => void) => play(OUTGOING);

export const soundOver = (): void => {
    const stop = play(HUNG_UP);
    setTimeout(stop, 900);
};
