import type { Ref } from "vue";
import { track } from "../../app/analytics";
import type { SpeechLink } from "./speechLink";
import { TARGET_RATE } from "./voiceAudio";
import { wakeHeard } from "./wakeWord";

// The wake listener's gate between the room and the sandbox: each phrase the segmenter cuts is heard only as far as it
// takes to tell whether it opens with the agent's name, and the rest of it goes to the sandbox only when it did. A
// phrase opened while the listener expects a request (`called`, `following`) is the request, so it streams whole.
//
// A phrase in `wake` mode goes in two parts on the wire: its first PROBE_MS (the probe), and, once the probe's words
// open with the name and this device's claim on the wake is granted, the whole phrase again as a phrase of its own, so
// the request is heard in one piece rather than stitched from two. A phrase that ends inside its probe is whole already.
//
// CAUGHT WHILE STILL SPOKEN (2026-12-15). The sandbox's running guesses at the probe ("Leon, fix th…") name the agent a
// second or so in, long before the pause that ends the phrase. A guess that opens with the name catches the phrase there
// and then: it is claimed, the person is told they are heard, and it stops being a probe and streams whole, its guesses
// becoming the request's words as they are said (`addressed`). Its final decides, as ever: a final that does not open
// with the name after all was talk, and lets go.

/**
 * How much of each phrase is heard to tell whether it opens with the name. Room for "Hey Leon," said slowly, and for a
 * short request whole: the segmenter closes a phrase only after a second and a half of quiet (voiceAudio.ts), which
 * streams too, so "Leon, fix the build" with its closing pause fits, and is heard once rather than twice.
 */
export const PROBE_MS = 4000;
const PROBE_SAMPLES = (PROBE_MS / 1000) * TARGET_RATE;

/** What a phrase means, fixed when it opens: listening for the name, or expecting the request itself. */
export type WakeMode = `wake` | `called` | `following`;

/** Words said to the agent: by name (`wake`), after the name alone (`called`), or back to an answer (`following`). */
export interface WakeRequest {
    readonly text: string;
    readonly via: WakeMode;
}

/**
 * What a heard phrase came to: the agent's name (`name`), words said to it (`request`: after the name, or while it
 * expected a reply), or talk that was not for it (`talk`).
 */
export type HeardVerdict = `name` | `request` | `talk`;

/**
 * The person speaking to the agent now: a phrase that opened with its name, or one begun while it expects a request,
 * from the moment that is known until its words are handed on or turn out not to be for it. `words` are the request so
 * far, as the running guess has them ("" before the first).
 */
export interface Addressed {
    readonly words: string;
}

/** What the gate needs of the listener around it. */
export interface GateHost {
    readonly mode: () => WakeMode;
    readonly word: () => string;
    /** The live wire, dialled if it is not up. */
    readonly wire: () => SpeechLink;
    /** Claims the wake for this device; false when another device of the same person holds it. */
    readonly claim: () => Promise<boolean>;
    readonly request: (request: WakeRequest) => void;
    /** The name was said on its own: the next phrase is the request. `announced`: the catch already said it was heard. */
    readonly called: (announced: boolean) => void;
    /** A running guess named the agent while the phrase is still being spoken: tell the person they are heard. */
    readonly caught: () => void;
    /** A caught phrase turned out not to be for the agent (its final did not open with the name). */
    readonly missed: () => void;
    /** Every phrase's words as the model wrote them and what they came to, so the person can see what was heard. */
    readonly heard: (text: string, verdict: HeardVerdict) => void;
    /** Nothing is open or in flight any more, so the wire may be let go. */
    readonly idle: () => void;
    readonly speaking: Ref<boolean>;
    readonly hearing: Ref<number>;
    readonly addressed: Ref<Addressed | undefined>;
}

// A phrase as the gate follows it: its id on the wire, what it meant when it opened, and how far it has been heard.
interface Phrase {
    readonly id: number;
    // Fixed when it opens, except that a phrase begun before the name alone was heard becomes the request (`promote`).
    mode: WakeMode;
    // Samples sent so far while its part on the wire is still open; undefined once that part has ended.
    sent: number | undefined;
    // What was sent, kept until its part ends: the HTTP door (a daemon without the live wire) hears the samples `end`
    // hands over rather than what streamed before it.
    head: Float32Array[];
    // The wire heard the whole phrase (it ended inside the probe, or it was streamed whole).
    whole: boolean;
    // A running guess named the agent while its probe streamed: it streams whole from then on, and its final decides.
    caught: boolean;
    verdict: `pending` | `wake` | `talk`;
    // The whole phrase, once it ended, while the probe's verdict is still out.
    full?: Float32Array;
    claimed?: Promise<boolean>;
}

const joined = (parts: readonly Float32Array[]): Float32Array => {
    const out = new Float32Array(parts.reduce((total, part) => total + part.length, 0));
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
};

// The first word off, for the rare whole phrase whose opening the model heard differently the second time.
const withoutFirstWord = (text: string): string => text.replace(/^\s*\S+[\s\p{P}]*/u, ``).trim();

export class PhraseGate {
    private nextId = 0;
    private open: Phrase | undefined;
    private readonly phrases = new Map<number, Phrase>();
    // The phrase `addressed` speaks for, while one does.
    private attending: number | undefined;

    constructor(private readonly host: GateHost) {}

    /** Phrases neither open nor waiting on the wire. */
    get quiet(): boolean {
        return this.open === undefined && this.phrases.size === 0;
    }

    /**
     * The name was just heard on its own while the next phrase is already being spoken ("Leon" … "fix the build", the
     * second begun before the first was heard back): that phrase is the request, so it stops being a probe and streams
     * whole. False when no phrase is open early enough to be one.
     */
    readonly promote = (): boolean => {
        const phrase = this.open;
        if (phrase?.mode !== `wake` || phrase.sent === undefined) {
            return false;
        }
        phrase.mode = `called`;
        if (this.attending !== phrase.id) {
            this.attend(phrase, ``);
        }
        return true;
    };

    /** Forgets everything in flight: the wire it was on is gone. */
    readonly reset = (): void => {
        this.open = undefined;
        this.phrases.clear();
        this.attending = undefined;
        this.host.speaking.value = false;
        this.host.hearing.value = 0;
        this.host.addressed.value = undefined;
    };

    /* ---- the segmenter's side ---- */

    readonly begin = (opening: Float32Array): void => {
        this.host.speaking.value = true;
        const phrase: Phrase = { id: this.nextId++, mode: this.host.mode(), sent: 0, head: [], whole: false, caught: false, verdict: `pending` };
        this.open = phrase;
        this.phrases.set(phrase.id, phrase);
        // Begun while a request is expected: it is one from its first sound.
        if (phrase.mode !== `wake`) {
            this.attend(phrase, ``);
        }
        const head = this.probing(phrase) ? opening.subarray(0, PROBE_SAMPLES) : opening;
        this.host.wire().begin(phrase.id, head);
        phrase.sent = head.length;
        phrase.head.push(head);
        this.probeFull(phrase);
    };

    readonly audio = (frame: Float32Array): void => {
        const phrase = this.open;
        if (phrase?.sent === undefined) {
            return;
        }
        const room = this.probing(phrase) ? PROBE_SAMPLES - phrase.sent : frame.length;
        const part = frame.length <= room ? frame : frame.subarray(0, room);
        this.host.wire().audio(phrase.id, part);
        phrase.sent += part.length;
        phrase.head.push(part);
        this.probeFull(phrase);
    };

    readonly end = (samples: Float32Array): void => {
        this.host.speaking.value = false;
        const phrase = this.open;
        this.open = undefined;
        if (phrase === undefined) {
            return;
        }
        if (phrase.sent !== undefined) {
            // Ended inside its probe, or streamed whole: the wire heard all of it, and these are its samples trimmed.
            phrase.whole = true;
            this.endOnWire(phrase, samples);
            return;
        }
        if (phrase.verdict === `wake`) {
            this.sendWhole(phrase, samples);
        } else if (phrase.verdict === `pending`) {
            phrase.full = samples;
        } else {
            this.forget(phrase);
        }
    };

    readonly drop = (): void => {
        this.host.speaking.value = false;
        const phrase = this.open;
        this.open = undefined;
        if (phrase === undefined) {
            return;
        }
        if (phrase.sent === undefined && phrase.verdict === `pending`) {
            // Its probe is still being heard back: whatever the words are, the phrase they open is gone.
            phrase.verdict = `talk`;
            return;
        }
        if (phrase.sent !== undefined) {
            this.host.wire().drop(phrase.id);
        }
        this.letGo(phrase);
        this.forget(phrase);
    };

    /* ---- the wire's side ---- */

    /** The running guess at the phrase still being spoken: the whole of it so far. */
    readonly partial = (id: number, text: string): void => {
        const phrase = this.phrases.get(id);
        if (phrase === undefined) {
            return;
        }
        if (this.probing(phrase)) {
            this.guessedProbe(phrase, text);
            return;
        }
        if (this.attending === phrase.id) {
            this.host.addressed.value = { words: this.wordsOf(phrase, text) };
        }
    };

    readonly final = (id: number, text: string): void => {
        const phrase = this.settle(id);
        if (phrase === undefined) {
            return;
        }
        if (phrase.verdict === `talk`) {
            this.forget(phrase);
            return;
        }
        if (phrase.mode !== `wake`) {
            this.forget(phrase);
            this.letGo(phrase);
            this.expected(phrase.mode, text);
            return;
        }
        if (phrase.caught) {
            this.forget(phrase);
            this.caughtWhole(phrase, text);
            return;
        }
        if (phrase.verdict === `wake`) {
            // The whole phrase, heard again after its probe opened with the name.
            this.forget(phrase);
            this.host.heard(text, `request`);
            this.host.request({ text: wakeHeard(text, this.host.word())?.request ?? withoutFirstWord(text), via: `wake` });
            return;
        }
        this.probed(phrase, text);
    };

    /** One phrase could not be heard: it is let go, and the rest go on. */
    readonly failed = (id: number | undefined): void => {
        const phrase = id === undefined ? undefined : this.settle(id);
        if (phrase !== undefined) {
            this.letGo(phrase);
            this.forget(phrase);
        }
    };

    /* ---- the gate itself ---- */

    // Only the opening of a phrase in `wake` mode is heard, until it names the agent.
    private probing(phrase: Phrase): boolean {
        return phrase.mode === `wake` && !phrase.caught;
    }

    // A probe at its full length ends on the wire; the phrase goes on being cut locally, for its whole.
    private probeFull(phrase: Phrase): void {
        if (this.probing(phrase) && phrase.sent !== undefined && phrase.sent >= PROBE_SAMPLES) {
            this.endOnWire(phrase, joined(phrase.head));
        }
    }

    // A running guess at a probe still streaming: one that opens with the name catches the phrase.
    private guessedProbe(phrase: Phrase, text: string): void {
        // A probe already ended on the wire is decided by its final.
        if (phrase !== this.open || phrase.sent === undefined) {
            return;
        }
        const called = wakeHeard(text, this.host.word());
        if (called === undefined) {
            return;
        }
        track(`voice_wake_heard`, { whole: false, request: called.request !== ``, early: true });
        phrase.caught = true;
        phrase.verdict = `wake`;
        phrase.claimed = this.host.claim();
        this.attend(phrase, called.request);
        this.host.caught();
    }

    // The request in a running guess: less the name, where it opens with it; the guess before, where the name is all
    // there is of it so far in a caught phrase.
    private wordsOf(phrase: Phrase, text: string): string {
        const called = wakeHeard(text, this.host.word());
        if (called !== undefined) {
            return called.request;
        }
        return phrase.caught ? (this.host.addressed.value?.words ?? ``) : text.trim();
    }

    private attend(phrase: Phrase, words: string): void {
        this.attending = phrase.id;
        this.host.addressed.value = { words };
    }

    // The phrase is not being spoken to the agent any more: its words were handed on, or it was not for it after all.
    private letGo(phrase: Phrase): void {
        if (this.attending === phrase.id) {
            this.attending = undefined;
            this.host.addressed.value = undefined;
        }
    }

    // A caught phrase's final: the name and the request, once this device holds the wake, or talk after all.
    private caughtWhole(phrase: Phrase, text: string): void {
        const called = wakeHeard(text, this.host.word());
        if (called === undefined) {
            this.host.heard(text, `talk`);
            this.letGo(phrase);
            track(`voice_wake_retracted`, {});
            this.host.missed();
            return;
        }
        this.host.heard(text, called.request === `` ? `name` : `request`);
        void (phrase.claimed ?? Promise.resolve(true)).then((granted) => {
            this.letGo(phrase);
            this.granted(granted, called.request, true);
        });
    }

    private endOnWire(phrase: Phrase, samples: Float32Array): void {
        phrase.sent = undefined;
        phrase.head = [];
        this.host.hearing.value += 1;
        this.host.wire().end(phrase.id, samples);
    }

    private settle(id: number): Phrase | undefined {
        const phrase = this.phrases.get(id);
        if (phrase !== undefined && phrase.sent === undefined) {
            this.host.hearing.value = Math.max(0, this.host.hearing.value - 1);
        }
        return phrase;
    }

    private forget(phrase: Phrase): void {
        this.phrases.delete(phrase.id);
        if (this.quiet) {
            this.host.idle();
        }
    }

    // A phrase opened while a request was expected: all of it is the request, less the name if it was said again.
    private expected(mode: WakeMode, text: string): void {
        const called = wakeHeard(text, this.host.word());
        const request = called === undefined ? text.trim() : called.request;
        if (mode === `called` && request === ``) {
            this.host.heard(text, `name`);
            this.host.called(false);
            return;
        }
        this.host.heard(text, `request`);
        this.host.request({ text: request, via: called === undefined ? mode : `wake` });
    }

    // A probe's words: talk to let go, or the name, which is claimed and then heard whole.
    private probed(phrase: Phrase, text: string): void {
        const called = wakeHeard(text, this.host.word());
        this.host.heard(text, called === undefined ? `talk` : `name`);
        if (called === undefined) {
            phrase.verdict = `talk`;
            phrase.full = undefined;
            this.forget(phrase);
            return;
        }
        track(`voice_wake_heard`, { whole: phrase.whole, request: called.request !== `` });
        phrase.verdict = `wake`;
        phrase.claimed = this.host.claim();
        if (!phrase.whole) {
            if (phrase.full !== undefined) {
                this.sendWhole(phrase, phrase.full);
            }
            return;
        }
        this.forget(phrase);
        void phrase.claimed.then((granted) => this.granted(granted, called.request, false));
    }

    private granted(granted: boolean, request: string, announced: boolean): void {
        if (!granted) {
            track(`voice_wake_yielded`, {});
            return;
        }
        if (request === ``) {
            this.host.called(announced);
            return;
        }
        this.host.request({ text: request, via: `wake` });
    }

    private sendWhole(phrase: Phrase, samples: Float32Array): void {
        phrase.full = undefined;
        const claimed = phrase.claimed ?? Promise.resolve(true);
        void claimed.then((granted) => {
            if (!granted) {
                track(`voice_wake_yielded`, {});
                this.forget(phrase);
                return;
            }
            const whole: Phrase = { id: this.nextId++, mode: `wake`, sent: undefined, head: [], whole: true, caught: false, verdict: `wake` };
            this.phrases.delete(phrase.id);
            this.phrases.set(whole.id, whole);
            this.host.hearing.value += 1;
            const wire = this.host.wire();
            wire.begin(whole.id, samples);
            wire.end(whole.id, samples);
        });
    }
}
