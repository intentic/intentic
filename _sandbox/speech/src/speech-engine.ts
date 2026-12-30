import type { SpeechEngine } from "@intentic/sandbox-contract/schemas/speech";
import { createModelProcess, type ModelProcessDeps } from "./model-process.js";
import type { EmbedderSpec } from "./speaker-embedding.js";
import type { RecognizerSpec } from "./speech-recognizers.js";
import type { StreamHeard, VadSpec } from "./speech-vad.js";
import type { SpeechAsk, SpeechSaid } from "./speech-worker.js";

// The daemon's side of the speech process (speech-worker.ts). A process of its own rather than a worker thread for
// three reasons: a loaded model holds about a gigabyte that only an exit reliably hands back to the box, sherpa-onnx
// brings an ONNX Runtime of its own that should not share an address space with the one OCR loads, and a native crash
// in either takes down only this. Started by the first phrase or `load`, and stopped once idle (model-process.ts). An
// open listener's stream keeps it up however long it is quiet, and so does a microphone waiting for its name (`keep`),
// memory short or not: somebody switched that on, and a name that waits for a gigabyte to load is a name nobody heard.
//
// ONE THING AT A TIME, A PERSON FIRST (2026-12-01). The process works through its asks in order, so a phrase someone is
// waiting on would queue behind a listener's backlog if both went straight in. A `person` ask (dictation) goes at once,
// as it always did; a `background` one (a listener's phrase or voice) waits until nothing a person asked is in hand, and
// only one is ever out at a time, so a phrase waits behind at most one of them. A listener's detector pushes go at once:
// each is a few milliseconds of work.

/** Who is waiting on an ask: a `person` (dictation, sent at once) or nobody in particular (a listener, sent when free). */
type SpeechPriority = "person" | "background";

/** A listener's stream through the voice activity detector, in the process. Samples are 16 kHz offsets into the stream. */
export interface VadStream {
    readonly push: (at: number, samples: Float32Array) => Promise<StreamHeard>;
    readonly tick: (at: number, silence: number) => Promise<StreamHeard>;
    readonly close: () => void;
}

export interface SpeechProcess {
    readonly load: (spec: RecognizerSpec) => Promise<void>;
    // `names` are words to listen for (speech-recognizers.ts).
    readonly decode: (spec: RecognizerSpec, samples: Float32Array, priority?: SpeechPriority, names?: readonly string[]) => Promise<string>;
    // A voice to its embedding (speaker-embedding.ts), behind every phrase: only a listener asks.
    readonly embed: (spec: EmbedderSpec, samples: Float32Array) => Promise<Float32Array>;
    // Opens a stream through the detector; it holds the process up until it is closed.
    readonly stream: (spec: VadSpec) => VadStream;
    // In memory now, so its next phrase is heard without a load first.
    readonly loaded: (engine: SpeechEngine) => boolean;
    // Something is being heard, measured or loaded right now, or waits to be: what a running guess yields to.
    readonly busy: () => boolean;
    // A listener's stream is open, whether or not anyone is speaking into it now, or something keeps the process (`keep`).
    readonly listening: () => boolean;
    // Holds the process up, idle or not, until the answer is called; it starts and loads nothing.
    readonly keep: () => () => void;
    readonly close: () => void;
}

type Ask = (ask: SpeechAsk) => Promise<SpeechSaid>;

// The part of an answer its ask was for.
const said = <Part extends keyof SpeechSaid>(answer: SpeechSaid, part: Part): NonNullable<SpeechSaid[Part]> => {
    const held = answer[part];
    if (held === undefined || held === null) {
        throw new Error(`the speech process answered without the ${part} it was asked for`);
    }
    return held;
};

// Asks that are work (a phrase, a voice, a load) rather than a stream's detector pushes: what `busy` counts.
const isWork = ({ kind }: SpeechAsk): boolean => kind === "load" || kind === "decode" || kind === "embed";

interface PersonFirst {
    readonly ask: (priority: SpeechPriority, ask: SpeechAsk) => Promise<SpeechSaid>;
    // Background asks not sent yet.
    readonly waiting: () => number;
    // Refuses every background ask not sent yet: the process is being stopped.
    readonly refuse: (error: Error) => void;
}

// The order asks go to the process in (the header's ONE THING AT A TIME): a person's at once, a background one when
// nothing a person asked is out and no other background ask is.
const personFirst = (send: Ask): PersonFirst => {
    const waiting: { readonly go: () => void; readonly reject: (error: Error) => void }[] = [];
    let backgroundOut = false;
    let personOut = 0;
    const dispatch = (): void => {
        if (personOut > 0 || backgroundOut) {
            return;
        }
        const next = waiting.shift();
        if (next !== undefined) {
            backgroundOut = true;
            next.go();
        }
    };
    return {
        ask: (priority, ask) => {
            if (priority === "person") {
                personOut += 1;
                return send(ask).finally(() => {
                    personOut -= 1;
                    dispatch();
                });
            }
            return new Promise<SpeechSaid>((resolve, reject) => {
                const go = (): void =>
                    void send(ask)
                        .then(resolve, reject)
                        .finally(() => {
                            backgroundOut = false;
                            dispatch();
                        });
                waiting.push({ go, reject });
                dispatch();
            });
        },
        waiting: () => waiting.length,
        refuse: (error) => {
            for (const queued of waiting.splice(0)) {
                queued.reject(error);
            }
        },
    };
};

export const createSpeechProcess = (deps: ModelProcessDeps): SpeechProcess => {
    const streams = new Map<number, VadSpec>();
    // The streams the running process has open: a fresh one, after the last died, has none of them.
    const opened = new Set<number>();
    let nextStream = 0;
    let keeping = 0;
    const models = createModelProcess<SpeechAsk, SpeechSaid>(deps, {
        name: "speech",
        worker: new URL("./speech-worker", import.meta.url),
        held: () => keeping > 0 || streams.size > 0 || order.waiting() > 0,
        ended: () => opened.clear(),
    });
    const order = personFirst(models.ask);

    const streamAsk = async (stream: number, ask: SpeechAsk): Promise<StreamHeard> => {
        const spec = streams.get(stream);
        if (spec === undefined) {
            throw new Error("the speech stream is closed");
        }
        if (!opened.has(stream)) {
            // The open goes first, so it starts the process if it is down and the push behind it finds the stream there.
            opened.add(stream);
            // an open that fails is told to every push to the stream (speech-worker.ts), which its listener hears.
            void models.ask({ kind: "open", stream, spec }).catch(() => undefined);
        }
        return said(await models.ask(ask), "heard");
    };

    return {
        load: async (spec) => {
            if (!models.loaded(spec.engine)) {
                await order.ask("person", { kind: "load", spec });
                models.holds(spec.engine);
            }
        },
        decode: async (spec, samples, priority = "person", names) => {
            const text = said(await order.ask(priority, { kind: "decode", spec, samples, ...(names === undefined ? {} : { names }) }), "text");
            models.holds(spec.engine);
            return text;
        },
        embed: async (spec, samples) => said(await order.ask("background", { kind: "embed", spec, samples }), "embedding"),
        stream: (spec) => {
            const stream = nextStream++;
            streams.set(stream, spec);
            return {
                push: (at, samples) => streamAsk(stream, { kind: "push", stream, at, samples }),
                tick: (at, silence) => streamAsk(stream, { kind: "tick", stream, at, silence }),
                close: () => {
                    if (!streams.delete(stream)) {
                        return;
                    }
                    if (opened.delete(stream)) {
                        // a stream closed in a process that is going away is closed all the same.
                        void models.ask({ kind: "close", stream }).catch(() => undefined);
                    } else {
                        models.rest();
                    }
                },
            };
        },
        loaded: models.loaded,
        busy: () => order.waiting() > 0 || models.pending().some(isWork),
        listening: () => keeping > 0 || streams.size > 0,
        keep: () => {
            keeping += 1;
            let kept = true;
            return () => {
                if (kept) {
                    kept = false;
                    keeping -= 1;
                    models.rest();
                }
            };
        },
        close: () => {
            order.refuse(new Error("the speech process was stopped"));
            models.stop();
        },
    };
};
