import { within } from "@intentic/base/async";
import { openMicStream } from "./micChoice";
import { CAPTURE_WORKLET } from "./useVoiceInput";
import { resampleTo16k } from "./voiceAudio";

// The microphone the wake listener keeps open: captured in-page exactly as dictation captures it (the same worklet, the
// same 16 kHz frames), but held for as long as listening is on rather than for one press. Opening it is two separate
// permissions in a browser: the microphone (asked once per site) and sound (an AudioContext only runs after the page
// has been clicked at least once since it loaded). A page reloaded with listening on was deaf until that click, with
// nothing said about it, so where the browser can hand over the microphone's own frames (Chromium's
// MediaStreamTrackProcessor, which asks for no click) those are read instead. `running` and `resume` are for the rest.

export interface WakeMic {
    /** The microphone's name as the browser gives it ("Microphone (HyperX QuadCast)"), or empty when it gives none. */
    readonly label: string;
    /** The audio graph runs, so frames arrive. */
    readonly running: () => boolean;
    /** Asks the audio graph to run; settles once it does (which a browser holds back until the page is clicked). */
    readonly resume: () => Promise<void>;
    /** The microphone went away under it (unplugged, its permission taken back). */
    readonly onLost: (listener: () => void) => void;
    readonly close: () => void;
}

// How long a context may take to start by itself before the page counts as one nobody has clicked.
const STARTS_WITHIN_MS = 300;
// Frames gathered before they are handed on, as many as the worklet gathers: a track gives a hundred tiny ones a second.
const BATCH = 2048;

/** One stretch of a track's audio, as Chromium hands it over; typed here because the DOM's types leave the reader out. */
interface TrackAudio {
    readonly numberOfFrames: number;
    readonly sampleRate: number;
    readonly copyTo: (into: Float32Array, how: { readonly planeIndex: number; readonly format: `f32-planar` }) => void;
    readonly close: () => void;
}
type TrackProcessor = new (options: { readonly track: MediaStreamTrack }) => { readonly readable: ReadableStream<TrackAudio> };

const trackProcessor = (): TrackProcessor | undefined => {
    const found: unknown = Reflect.get(globalThis, `MediaStreamTrackProcessor`);
    // SAFETY: a constructor under this name is Chromium's, whose shape is the two types above.
    return typeof found === `function` ? (found as TrackProcessor) : undefined;
};

// The track's own frames, first channel, gathered and handed on at 16 kHz until the track ends or `signal` aborts.
const readTrack = async (Processor: TrackProcessor, track: MediaStreamTrack, onFrame: (samples: Float32Array) => void, signal: AbortSignal): Promise<void> => {
    const reader = new Processor({ track }).readable.getReader();
    signal.addEventListener(`abort`, () => void reader.cancel().catch(() => {}), { once: true });
    let batch = new Float32Array(BATCH);
    let filled = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            return;
        }
        const rate = value.sampleRate;
        const samples = new Float32Array(value.numberOfFrames);
        value.copyTo(samples, { planeIndex: 0, format: `f32-planar` });
        value.close();
        for (let at = 0; at < samples.length; ) {
            const part = samples.subarray(at, at + BATCH - filled);
            batch.set(part, filled);
            filled += part.length;
            at += part.length;
            if (filled === BATCH) {
                onFrame(resampleTo16k(batch, rate));
                batch = new Float32Array(BATCH);
                filled = 0;
            }
        }
    }
};

export type OpenWakeMic = (onFrame: (samples: Float32Array) => void) => Promise<WakeMic>;

export const openWakeMic: OpenWakeMic = async (onFrame) => {
    const stream = await openMicStream();
    const [track] = stream.getAudioTracks();
    const audio = new AudioContext();
    const reading = new AbortController();
    const close = (): void => {
        reading.abort();
        stream.getTracks().forEach((each) => each.stop());
        // closing a context that is already closing has nothing left to report.
        void audio.close().catch(() => {});
    };
    const opened = (graph: Pick<WakeMic, `running` | `resume`>): WakeMic => ({
        label: track?.label ?? ``,
        ...graph,
        onLost: (listener) => track?.addEventListener(`ended`, listener, { once: true }),
        close,
    });
    try {
        await within(audio.resume(), STARTS_WITHIN_MS, undefined);
        const Processor = trackProcessor();
        if (audio.state !== `running` && Processor !== undefined && track !== undefined) {
            // a read that ends in an error is a track gone, which `ended` and the listener's watch on its frames both say.
            void readTrack(Processor, track, onFrame, reading.signal).catch(() => {});
            return opened({ running: () => true, resume: () => Promise.resolve() });
        }
        const workletUrl = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: `text/javascript` }));
        try {
            await audio.audioWorklet.addModule(workletUrl);
        } finally {
            URL.revokeObjectURL(workletUrl);
        }
        const capture = new AudioWorkletNode(audio, `intentic-voice-capture`);
        capture.port.addEventListener(`message`, (event: MessageEvent<Float32Array>) => onFrame(resampleTo16k(event.data, audio.sampleRate)));
        // Unlike `onmessage`, addEventListener doesn't implicitly open the port.
        capture.port.start();
        audio.createMediaStreamSource(stream).connect(capture);
    } catch (cause) {
        close();
        throw cause;
    }
    return opened({ running: () => audio.state === `running`, resume: () => audio.resume() });
};
