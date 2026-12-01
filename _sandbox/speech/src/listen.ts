import { errorMessage } from "@intentic/base/errors";
import { type SpeechEngine, speechEngineFor, speechLanguage } from "@intentic/sandbox-contract/schemas/speech";
import { createTimeline, SAMPLE_RATE, type Timeline } from "./listen-timeline.js";
import type { EmbedderSpec } from "./speaker-embedding.js";
import { createSpeakers, MIN_VOICE_MS, type Speakers } from "./speakers.js";
import type { VadStream } from "./speech-engine.js";
import { SPEECH_MODELS } from "./speech-models.js";
import type { RecognizerSpec } from "./speech-recognizers.js";
import type { StreamHeard } from "./speech-vad.js";
import { type Speech, type SpeechBackground, spokenText } from "./transcribe.js";

/* LONG-FORM LISTENING (2026-12-01): a computer's sound (a call, a meeting, a video) as a running transcript. The caller
   pushes 16 kHz mono samples with the wall time at the computer of each chunk's first sample, and ticks while nothing
   plays; the voice activity detector in the speech process (speech-vad.ts) says where speech is; each stretch of it is
   heard once it ends, as a final segment, with running guesses (partials) while it goes on and the process has nothing
   better to do.

   - A segment ends at a pause of half a second, or at the quietest 100 ms of its last five seconds once it reaches 25,
     so Whisper's 30-second window is never exceeded and the transcript keeps moving through a monologue.
   - A tick is time that passed with nothing played: up to a second of it goes to the detector as silence, so a phrase
     closes when the sound stops instead of waiting for the next sound.
   - Hearing never blocks the caller and never holds more than about half a minute: once the oldest unheard audio is
     30 s behind the newest, the oldest is dropped down to 20 s and told as a recoverable "overrun".
   - Everything is asked at background priority (speech-engine.ts), so dictation in the same process goes first. */

const S = SAMPLE_RATE;
// The longest segment, and how far back from it the cut looks for the quietest point.
const CAP = 25 * S;
const CUT_SEARCH = 5 * S;
// Room around what the detector marked: Silero v5 starts a phrase late on a sudden onset after silence (on a real phrase
// it began 0.37 s into the first word), and a trailing consonant falls under its threshold.
const PAD_BEFORE = 0.4 * S;
const PAD_AFTER = 0.15 * S;
// Less than this is no phrase worth hearing.
const MIN_PIECE = 0.3 * S;
// A running guess needs this much of the phrase, and this much more of it than the last guess heard.
const MIN_PARTIAL = 1.2 * S;
const PARTIAL_EVERY = 1.5 * S;
// How far behind the newest sound the oldest unheard may fall before some is dropped, and how far back that drops to.
const MAX_BEHIND = 30 * S;
const KEEP_BEHIND = 20 * S;
// Silence put in for time that passed with nothing played: enough for the detector to close a phrase, and a whole
// number of its 512-sample windows, so none straddles the silence and the sound after it.
const FILL_MAX = 32 * 512;
// A chunk whose wall time is this far past where the last one ended follows a gap; closer, it is the same flow.
const GAP_MS = 250;
// The most sent to the detector at once, so its answers keep coming while the caller pushes.
const MAX_SEND = 5 * S;
// The detector keeps this much before what it has heard, for a phrase it starts before where it noticed it.
const HELD_BEFORE_HEARD = S;
// This many failures in a row of the detector, or of hearing, and the listener gives up.
const FAILURES_FATAL = 3;

/** A transcript segment: the contract's `TranscriptSegment` (schemas/audio.ts), a plain record like its parsed form. */
export interface ListenedSegment {
    type: "segment";
    id: number;
    /** `false` for a running guess at speech still going on, replaced by the final segment of the same id. */
    final: boolean;
    /** Wall time at the computer, ISO 8601. */
    start: string;
    end: string;
    text: string;
    /** `S1`, `S2`… with `diarize`: the same voice keeps its label for the listener's life. */
    speaker?: string;
    language?: string;
}

export type ListenerError =
    /** Sound dropped to keep up: the transcript has a gap from `start` to `end`. */
    | {
          readonly kind: "overrun";
          readonly recoverable: true;
          readonly droppedMs: number;
          readonly start: string;
          readonly end: string;
          readonly message: string;
      }
    /** Something failed; a listener that cannot go on (`recoverable: false`) has stopped. */
    | { readonly kind: "failed"; readonly recoverable: boolean; readonly message: string };

export interface ListenerOptions {
    /** Which model hears it; left out, the language's (`speechEngineFor`). */
    readonly engine?: SpeechEngine;
    /** The language spoken, a BCP 47 tag; left out, the model tells by itself. */
    readonly language?: string;
    /** Label who spoke (`S1`, `S2`…); fetches the speaker model the first time. */
    readonly diarize?: boolean;
    readonly onSegment: (segment: ListenedSegment) => void;
    readonly onError: (error: ListenerError) => void;
}

export interface Listener {
    /** 16 kHz mono samples, the first of them captured at `wallMs` at the computer. Never blocks. */
    readonly push: (samples: Float32Array, wallMs: number) => void;
    /** Time passed to `wallMs` with nothing played. */
    readonly tick: (wallMs: number) => void;
    /** Resolves once everything pushed so far is heard and told, speech still going on ended where the pushes end. */
    readonly flush: () => Promise<void>;
    /** Stops at once: nothing more is told, and the speech process is free to idle. */
    readonly close: () => void;
}

// A stretch of speech in timeline offsets: still going on while it is `open`, then queued to be heard. Its id is given
// when it is first told (a guess or its final), so one that turns out to hold no words uses none.
interface Piece {
    start: number;
    end: number;
    id: number | undefined;
    // The last running guess told for it.
    guess: string;
}

interface Models {
    readonly recognizer: RecognizerSpec;
    readonly speaker: EmbedderSpec | undefined;
}

interface Flush {
    readonly target: number;
    readonly resolve: () => void;
    endedOpen: boolean;
}

interface Live {
    readonly options: ListenerOptions;
    readonly background: SpeechBackground;
    readonly engine: SpeechEngine;
    readonly language: string | undefined;
    readonly audio: Timeline;
    readonly speakers: Speakers;
    dead: boolean;
    stream: VadStream | undefined;
    models: Models | undefined;
    // Wall time where the last chunk ended, and the silence put in since the last sound.
    wallEnd: number | undefined;
    filled: number;
    // The detector: sent up to `sent`, answered for everything up to `answered`, heard through `heard`; one ask out at most.
    sent: number;
    answered: number;
    heard: number;
    detecting: boolean;
    // Nothing before `consumed` is heard again: it was queued, dropped or was silence.
    consumed: number;
    open: Piece | undefined;
    readonly queue: Piece[];
    // A final or a guess is being heard (`hearing`, the final's start offset when it is one).
    working: boolean;
    hearing: number | undefined;
    // Where the detector had heard to at the last guess, when that guess ended and how long it took.
    guessedAt: number;
    guessEnded: number;
    guessMs: number;
    nextId: number;
    detectorFailures: number;
    hearingFailures: number;
    readonly flushes: Flush[];
}

const iso = (ms: number): string => new Date(ms).toISOString();

const fail = (live: Live, message: string, recoverable: boolean): void => {
    if (live.dead) {
        return;
    }
    live.options.onError({ kind: "failed", recoverable, message });
    if (!recoverable) {
        shutdown(live);
    }
};

const shutdown = (live: Live): void => {
    live.dead = true;
    live.stream?.close();
    live.queue.length = 0;
    live.open = undefined;
    for (const flush of live.flushes.splice(0)) {
        flush.resolve();
    }
};

const tell = (live: Live, piece: Piece, end: number, final: boolean, text: string, speaker: string | undefined): void => {
    piece.id ??= live.nextId++;
    const segment: ListenedSegment = {
        type: "segment",
        id: piece.id,
        final,
        start: iso(live.audio.wallAt(piece.start)),
        end: iso(live.audio.wallAt(end)),
        text,
    };
    if (speaker !== undefined) {
        segment.speaker = speaker;
    }
    if (live.language !== undefined) {
        segment.language = live.language;
    }
    live.options.onSegment(segment);
};

// A piece done with: queued to be heard when it holds enough (or was already told as a guess, which its final replaces).
const enqueue = (live: Live, piece: Piece): void => {
    if (piece.end - piece.start >= MIN_PIECE || piece.id !== undefined) {
        live.queue.push(piece);
    }
    live.consumed = Math.max(live.consumed, piece.end);
};

// A segment that reached the cap is cut at the quietest point of its last few seconds, and the rest goes on as the next.
const cutLong = (live: Live): void => {
    for (let open = live.open; open !== undefined && live.heard - open.start >= CAP; open = live.open) {
        open.end = live.audio.quietest(open.start + CAP - CUT_SEARCH, open.start + CAP);
        enqueue(live, open);
        live.open = { start: open.end, end: open.end, id: undefined, guess: "" };
    }
};

const onHeard = (live: Live, heard: StreamHeard): void => {
    live.heard = Math.max(live.heard, heard.heard);
    for (const [start, end] of heard.closed) {
        const piece = live.open ?? { start, end, id: undefined, guess: "" };
        const padded = live.audio.padded(start, end, PAD_BEFORE, PAD_AFTER, GAP_MS);
        live.open = undefined;
        piece.start = Math.max(padded.start, live.consumed);
        piece.end = Math.max(piece.start, Math.min(padded.end, live.audio.end()));
        enqueue(live, piece);
    }
    const open = live.open;
    if (heard.open === undefined && open !== undefined) {
        // Speech the detector no longer hears, though it reported no end: it ends where the detector got to.
        live.open = undefined;
        open.end = Math.max(open.start, live.heard);
        enqueue(live, open);
    } else if (heard.open !== undefined) {
        const start = live.audio.padded(heard.open, live.heard, PAD_BEFORE, 0, GAP_MS).start;
        live.open ??= { start: Math.max(start, live.consumed), end: 0, id: undefined, guess: "" };
    }
    cutLong(live);
};

const sendToDetector = (live: Live): void => {
    const { stream } = live;
    const from = live.sent;
    if (live.dead || stream === undefined || live.detecting || from >= live.audio.end()) {
        return;
    }
    const run = live.audio.runAt(from, Math.min(live.audio.end(), from + MAX_SEND));
    live.detecting = true;
    live.sent = run.end;
    void detect(live, run.silent ? stream.tick(from, run.end - from) : stream.push(from, live.audio.read(from, run.end)), run.end);
};

const detect = async (live: Live, asked: Promise<StreamHeard>, sentTo: number): Promise<void> => {
    let heard: StreamHeard;
    try {
        heard = await asked;
    } catch (error) {
        detectorFailed(live, errorMessage(error));
        return;
    }
    live.detecting = false;
    if (live.dead) {
        return;
    }
    live.detectorFailures = 0;
    live.answered = Math.max(live.answered, sentTo);
    onHeard(live, heard);
    advance(live);
};

// The detector's process failed: what it heard of the phrase going on is heard as it stands, and what it never answered
// for goes again, to the fresh process the next ask starts.
const detectorFailed = (live: Live, message: string): void => {
    live.detecting = false;
    if (live.dead) {
        return;
    }
    live.detectorFailures += 1;
    const open = live.open;
    if (open !== undefined) {
        live.open = undefined;
        open.end = Math.max(open.start, live.heard);
        enqueue(live, open);
    }
    live.sent = Math.max(live.heard, live.consumed);
    fail(live, `the voice activity detector failed: ${message}`, live.detectorFailures < FAILURES_FATAL);
    advance(live);
};

// The detector heard everything pushed before a flush: the phrase still going on ends there.
const endOpenAt = (live: Live, flush: Flush): void => {
    flush.endedOpen = true;
    const open = live.open;
    if (open !== undefined && open.start < flush.target) {
        live.open = undefined;
        open.end = flush.target;
        enqueue(live, open);
    }
};

// Before `pump`, so the phrase a flush ends is heard in the same pass: once the source has ended (a stop, a switch
// turned off mid-phrase) no push or tick comes to move the listener again.
const endFlushed = (live: Live): void => {
    for (const flush of live.flushes) {
        if (!flush.endedOpen && live.answered >= flush.target) {
            endOpenAt(live, flush);
        }
    }
};

const settle = (live: Live): void => {
    const unheard = Math.min(live.queue[0]?.start ?? Infinity, live.hearing ?? Infinity);
    const done = live.flushes.filter((flush) => flush.endedOpen && unheard >= flush.target);
    for (const flush of done) {
        live.flushes.splice(live.flushes.indexOf(flush), 1);
        flush.resolve();
    }
};

const guessDue = (live: Live, open: Piece | undefined): open is Piece =>
    open !== undefined &&
    SPEECH_MODELS[live.engine].partials &&
    live.heard - open.start >= MIN_PARTIAL &&
    live.heard - live.guessedAt >= PARTIAL_EVERY &&
    // Never more than half the time spent guessing, and only while nothing else waits to be heard.
    performance.now() - live.guessEnded >= live.guessMs &&
    live.background.idle();

const hearFinal = async (live: Live, piece: Piece, models: Models): Promise<void> => {
    live.working = true;
    live.hearing = piece.start;
    const samples = live.audio.read(piece.start, piece.end);
    let text: string | undefined;
    try {
        // Too short to hear is a segment already told as a guess and then cut short: the guess stands as its words.
        text = samples.length < MIN_PIECE ? undefined : spokenText(live.engine, await live.background.decode(models.recognizer, samples));
        live.hearingFailures = 0;
    } catch (error) {
        live.hearingFailures += 1;
        fail(live, `hearing a segment failed: ${errorMessage(error)}`, live.hearingFailures < FAILURES_FATAL);
    }
    const speaker = models.speaker === undefined ? undefined : await speakerOf(live, models.speaker, samples, text);
    live.working = false;
    live.hearing = undefined;
    if (!live.dead && ((text !== undefined && text !== "") || piece.id !== undefined)) {
        tell(live, piece, piece.end, true, text ?? piece.guess, speaker);
    }
};

const speakerOf = async (live: Live, spec: EmbedderSpec, samples: Float32Array, text: string | undefined): Promise<string | undefined> => {
    const durationMs = (samples.length / S) * 1000;
    let embedding: Float32Array | undefined;
    if (text !== undefined && text !== "" && durationMs >= MIN_VOICE_MS) {
        try {
            embedding = await live.background.embed(spec, samples);
        } catch (error) {
            fail(live, `telling who spoke failed: ${errorMessage(error)}`, true);
        }
    }
    return live.speakers.label(embedding, durationMs);
};

const hearGuess = async (live: Live, open: Piece, models: Models): Promise<void> => {
    live.working = true;
    live.guessedAt = live.heard;
    const began = performance.now();
    const end = Math.min(live.audio.end(), open.start + CAP);
    let text = "";
    try {
        text = spokenText(live.engine, await live.background.decode(models.recognizer, live.audio.read(open.start, end)));
    } catch {
        // allow(silent-catch): a failed guess is only a missing preview; the segment's final says what went wrong, if anything did.
    }
    live.guessEnded = performance.now();
    live.guessMs = live.guessEnded - began;
    live.working = false;
    if (!live.dead && live.open === open && text !== "" && text !== open.guess) {
        open.guess = text;
        tell(live, open, end, false, text, undefined);
    }
};

// Hears the next thing: the oldest queued segment, else a guess at the one going on when that is due.
const pump = (live: Live): void => {
    const { models } = live;
    if (live.dead || models === undefined || live.working) {
        return;
    }
    const piece = live.queue.shift();
    if (piece !== undefined) {
        void working(live, hearFinal(live, piece, models));
    } else if (guessDue(live, live.open)) {
        void working(live, hearGuess(live, live.open, models));
    }
};

const working = async (live: Live, work: Promise<void>): Promise<void> => {
    try {
        await work;
    } catch (error) {
        fail(live, `the listener failed: ${errorMessage(error)}`, false);
    }
    advance(live);
};

// Sound the listener has fallen too far behind on is dropped, oldest first, and told.
const keepUp = (live: Live): void => {
    const end = live.audio.end();
    const oldest = Math.min(live.queue[0]?.start ?? Infinity, live.open?.start ?? Infinity, live.heard);
    if (end - oldest <= MAX_BEHIND) {
        return;
    }
    const before = end - KEEP_BEHIND;
    let dropped = 0;
    let from = Infinity;
    let to = 0;
    const drop = (start: number, stop: number): void => {
        dropped += stop - start;
        from = Math.min(from, start);
        to = Math.max(to, stop);
    };
    for (let piece = live.queue[0]; piece !== undefined && piece.start < before; piece = live.queue[0]) {
        live.queue.shift();
        drop(piece.start, piece.end);
        // A segment already told as a guess keeps the guess as its final: those words were heard.
        if (piece.id !== undefined && !live.dead) {
            tell(live, piece, piece.end, true, piece.guess, undefined);
        }
    }
    if (live.open !== undefined && live.open.start < before) {
        drop(live.open.start, before);
        live.open.start = before;
    }
    if (live.sent < before) {
        // Sound the detector was never sent: the next push starts it afresh after the gap (speech-vad.ts).
        drop(Math.max(live.sent, live.heard), before);
        live.sent = before;
    }
    live.consumed = Math.max(live.consumed, before);
    if (dropped > 0) {
        const droppedMs = Math.round((dropped / S) * 1000);
        live.options.onError({
            kind: "overrun",
            recoverable: true,
            droppedMs,
            start: iso(live.audio.wallAt(from)),
            end: iso(live.audio.wallAt(to)),
            message: `fell behind the sound and dropped ${(droppedMs / 1000).toFixed(1)} s of it`,
        });
    }
};

// After anything moved: keep up, feed the detector, end what a flush waits on, hear what is next, let go of what nothing
// reads, answer flushes.
const advance = (live: Live): void => {
    if (live.dead) {
        return;
    }
    keepUp(live);
    sendToDetector(live);
    endFlushed(live);
    pump(live);
    settle(live);
    const reading = Math.min(live.queue[0]?.start ?? Infinity, live.open?.start ?? Infinity, live.hearing ?? Infinity);
    live.audio.release(Math.min(reading, live.heard - HELD_BEFORE_HEARD, live.sent));
};

// Time that passed with nothing played, up to `wallMs`: silence for the detector, up to FILL_MAX since the last sound.
const fillSilence = (live: Live, wallMs: number): void => {
    const { wallEnd } = live;
    if (wallEnd === undefined) {
        return;
    }
    const samples = Math.min(Math.floor(((wallMs - wallEnd) * S) / 1000), FILL_MAX - live.filled);
    if (samples > 0) {
        live.audio.append(new Float32Array(samples), wallEnd, true);
        live.filled += samples;
        live.wallEnd = wallEnd + (samples / S) * 1000;
    }
};

const start = async (live: Live): Promise<void> => {
    try {
        const vad = await live.background.vad();
        if (live.dead) {
            return;
        }
        live.stream = live.background.stream(vad);
        advance(live);
        const [recognizer, speaker] = await Promise.all([
            live.background.recognizer(live.engine, live.options.language),
            live.options.diarize === true ? live.background.speaker() : undefined,
        ]);
        live.models = { recognizer, speaker };
        advance(live);
    } catch (error) {
        fail(live, `the listener could not start: ${errorMessage(error)}`, false);
    }
};

/** Starts transcribing a long stream of sound with this sandbox's speech models; see the header for how it is cut. */
export const createListener = (speech: Speech, options: ListenerOptions): Listener => {
    const live: Live = {
        options,
        background: speech.background,
        engine: options.engine ?? speechEngineFor(options.language),
        language: speechLanguage(options.language),
        audio: createTimeline(),
        speakers: createSpeakers(),
        dead: false,
        stream: undefined,
        models: undefined,
        wallEnd: undefined,
        filled: 0,
        sent: 0,
        answered: 0,
        heard: 0,
        detecting: false,
        consumed: 0,
        open: undefined,
        queue: [],
        working: false,
        hearing: undefined,
        guessedAt: -Infinity,
        guessEnded: -Infinity,
        guessMs: 0,
        nextId: 0,
        detectorFailures: 0,
        hearingFailures: 0,
        flushes: [],
    };
    void start(live);
    return {
        push: (samples, wallMs) => {
            if (live.dead || samples.length === 0) {
                return;
            }
            if (live.wallEnd !== undefined && wallMs - live.wallEnd > GAP_MS) {
                fillSilence(live, wallMs);
            }
            // A chunk that claims to start before the last one ended is taken as following it: wall time never runs back.
            const wall = Math.max(wallMs, live.wallEnd ?? wallMs);
            live.audio.append(samples, wall, false);
            live.wallEnd = wall + (samples.length / S) * 1000;
            live.filled = 0;
            advance(live);
        },
        tick: (wallMs) => {
            if (live.dead) {
                return;
            }
            fillSilence(live, wallMs);
            advance(live);
        },
        flush: () =>
            live.dead
                ? Promise.resolve()
                : new Promise<void>((resolve) => {
                      live.flushes.push({ target: live.audio.end(), resolve, endedOpen: false });
                      advance(live);
                  }),
        close: () => shutdown(live),
    };
};
