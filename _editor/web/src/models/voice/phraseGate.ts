import type { Ref } from "vue";
import { track } from "../../app/analytics";
import type { SpeechLink } from "./speechLink";
import { TARGET_RATE } from "./voiceAudio";
import { hesitates, wakeCalled, wakeHeard, wakeKept } from "./wakeWord";

// The wake listener's gate between the room and the sandbox: each phrase the segmenter cuts is heard only as far as it
// takes to tell whether it calls the agent by name, and the rest of it goes to the sandbox only when it did. A phrase
// opened while the listener expects a request (`called`, `adding`, `following`) is the request, so it streams whole.
//
// A phrase in `wake` mode goes in two parts on the wire: its first PROBE_MS (the probe), and, once the probe's words
// call the agent, the whole phrase again as a phrase of its own, so the request is heard in one piece rather than stitched
// from two. A phrase that ends inside its probe is whole already.
//
// CAUGHT WHILE STILL SPOKEN (2026-12-15). The sandbox's running guesses at the probe ("Leon, fix th…") name the agent
// while the person is still speaking. A guess that calls it catches the phrase there and then: it is claimed, the person
// is told they are heard, and it stops being a probe and streams whole, its guesses becoming the request's words as they
// are said (`addressed`). Its final decides, as ever: a final that does not call the agent after all was talk, and lets go.
//
// NOTHING SAID AFTER THE NAME IS LOST (2026-12-26). A phrase ends at a short pause, so "Leon … fix the build … and run the
// tests" is three of them, and on a busy sandbox the second and third are over before the first is heard back. Each was
// opened as talk and thrown away. A phrase that follows closely on one said to the agent is more of the same, so it is
// taken as such the moment the first one's verdict is in (`carryOn`), whatever has become of it by then.
//
// A SOUND IS NOT YET A WORD (2026-12-31). A phrase begun while an answer was expected was taken for one from its first loud
// frame, and most are keys, chairs and music: the surface and the window's light came on and went off with each of them (more
// than half of 85 phrases in one spoken exchange were nobody). Until a word is heard in it, such a phrase only stirs
// (`stirring`): what waits for the person waits a little longer, and nothing on screen moves.

/**
 * How much of each phrase is heard to tell whether it calls the agent. Room for "Hey Leon," said slowly, and for a short
 * request whole, so "Leon, fix the build" with its closing pause is heard once rather than twice.
 */
export const PROBE_MS = 4000;
const PROBE_SAMPLES = (PROBE_MS / 1000) * TARGET_RATE;

// How long a quiet ends a phrase: a clause's pause while it is the room's talk or the name alone, so a name said after it
// opens a phrase of its own; a thinking pause once a request is being said.
const TALK_PAUSE_MS = 700;
const REQUEST_PAUSE_MS = 1200;
// The longest a phrase may be, addressed to the agent (the wire's own limit) and not: a radio that never pauses is cut, so
// that a name said over it opens a phrase soon.
const REQUEST_MAX_MS = 60_000;
const TALK_MAX_MS = 8000;
/** How soon after a phrase said to the agent the next has to begin to be more of it. */
const CARRY_ON_MS = 1500;
/** How long an expected phrase may go without a word heard in it before nobody waits for it any more. */
const STIR_MS = 2500;

/** What a phrase means, fixed when it opens: listening for the name, or expecting the request, more of it, or a reply. */
export type WakeMode = `wake` | `called` | `adding` | `following`;

/**
 * Words said to the agent: by name (`wake`), after the name alone (`called`), on top of a request it already has
 * (`adding`), or back to an answer (`following`).
 */
export interface WakeRequest {
    readonly text: string;
    readonly via: WakeMode;
    /** The name it was said to; undefined for words said back or added without one. */
    readonly name: string | undefined;
}

/**
 * What a heard phrase came to: the agent's name (`name`), words said to it (`request`: after the name, or while it
 * expected a reply), or talk that was not for it (`talk`).
 */
export type HeardVerdict = `name` | `request` | `talk`;

/**
 * Why words said to the agent went nowhere: another device of the same person took them (`elsewhere`), they turned out not
 * to be for it (`misheard`), or the sandbox could not hear them back (`lost`).
 */
export type WakeMiss = `elsewhere` | `misheard` | `lost`;

/**
 * The person speaking to the agent now: a phrase that called it by name, or one with words in it begun while it expects a
 * request, from the moment that is known until its words are handed on or turn out not to be for it. `words` are the request so far, as the
 * running guess has them ("" before the first). `settled`: they have stopped speaking, and its last words are being
 * written down. `name`: the name they called, once they called one.
 */
export interface Addressed {
    readonly words: string;
    readonly settled: boolean;
    readonly name: string | undefined;
}

/** What the gate needs of the listener around it. */
export interface GateHost {
    readonly mode: () => WakeMode;
    /** Every name that is listened for. */
    readonly names: () => readonly string[];
    /** The name said on its own that a phrase opened in `called` mode is the request of. */
    readonly name: () => string | undefined;
    readonly now: () => number;
    readonly after: (ms: number, run: () => void) => () => void;
    /** The sandbox hears a phrase as it is said, so one with no words in it so far has none. */
    readonly ready: () => boolean;
    /** The live wire, dialled if it is not up. */
    readonly wire: () => SpeechLink;
    /** Claims the wake for this device; false when another device of the same person holds it. */
    readonly claim: () => Promise<boolean>;
    readonly request: (request: WakeRequest) => void;
    /** A name was said on its own: the next phrase is the request. `announced`: the person was already told it was heard. */
    readonly called: (announced: boolean, name: string | undefined) => void;
    /** A running guess named the agent while the phrase is still being spoken: tell the person they are heard. */
    readonly caught: (name: string) => void;
    /** Words the person was told are heard went nowhere, and why. */
    readonly missed: (why: WakeMiss, words: string) => void;
    /** Every phrase's words as the model wrote them and what they came to, so the person can see what was heard. */
    readonly heard: (text: string, verdict: HeardVerdict, name?: string) => void;
    readonly speaking: Ref<boolean>;
    readonly hearing: Ref<number>;
    readonly addressed: Ref<Addressed | undefined>;
    /** A sound that may be the start of what is expected: no word heard in it yet. */
    readonly stirring: Ref<boolean>;
}

// A phrase as the gate follows it: its id on the wire, what it meant when it opened, and how far it has been heard.
interface Phrase {
    readonly id: number;
    readonly openedAt: number;
    endedAt: number | undefined;
    // Fixed when it opens, except that a phrase following closely on one said to the agent becomes more of it (`carryOn`).
    mode: WakeMode;
    // Samples sent so far while its part on the wire is still open; undefined once that part has ended.
    sent: number | undefined;
    // Every frame of it so far, while it is spoken: what a probe ends with, and what is sent again once a probe already
    // ended turns out to have called the agent.
    readonly spoken: Float32Array[];
    // The wire heard the whole phrase (it ended inside the probe, or it was streamed whole).
    whole: boolean;
    // A running guess named the agent while its probe streamed: it streams whole from then on, and its final decides.
    caught: boolean;
    // Its probe's own final called the agent, which a second hearing of the whole cannot take back.
    named: boolean;
    // The name it called, or the one called just before it, whose request it is.
    name: string | undefined;
    // The request in the last guess that named the agent: what the person has been shown they said.
    shown: string;
    verdict: `pending` | `wake` | `talk`;
    // The whole phrase, once it ended, while the probe's verdict is still out.
    full?: Float32Array | undefined;
    claimed?: Promise<boolean> | undefined;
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

export class PhraseGate {
    private nextId = 0;
    private open: Phrase | undefined;
    private readonly phrases = new Map<number, Phrase>();
    // The phrase `addressed` speaks for, while one does.
    private attending: number | undefined;
    // The phrase `stirring` speaks for, while one does.
    private stirred: number | undefined;
    private stopStir: () => void = () => {};
    // The parts ended on the wire and not heard back, by id.
    private readonly awaited = new Set<number>();

    constructor(private readonly host: GateHost) {}

    /** How long a quiet ends the phrase being spoken now. */
    readonly pauseMs = (): number => {
        const phrase = this.open;
        const requesting = phrase !== undefined && (phrase.mode !== `wake` || (phrase.caught && (this.host.addressed.value?.words ?? ``) !== ``));
        return requesting ? REQUEST_PAUSE_MS : TALK_PAUSE_MS;
    };

    /** How long the phrase being spoken now may grow. */
    readonly maxMs = (): number => (this.open !== undefined && this.probing(this.open) ? TALK_MAX_MS : REQUEST_MAX_MS);

    /** Forgets everything in flight: the wire it was on is gone. */
    readonly reset = (): void => {
        this.open = undefined;
        this.phrases.clear();
        this.awaited.clear();
        this.attending = undefined;
        this.still();
        this.host.speaking.value = false;
        this.host.hearing.value = 0;
        this.host.addressed.value = undefined;
    };

    /* ---- the segmenter's side ---- */

    readonly begin = (opening: Float32Array): void => {
        this.host.speaking.value = true;
        const phrase = this.fresh(this.host.mode(), this.host.now());
        phrase.name = phrase.mode === `called` ? this.host.name() : undefined;
        this.open = phrase;
        if (phrase.mode !== `wake`) {
            this.expect(phrase);
        }
        const head = this.probing(phrase) ? opening.subarray(0, PROBE_SAMPLES) : opening;
        this.host.wire().begin(phrase.id, head);
        phrase.sent = head.length;
        phrase.spoken.push(opening);
        this.probeFull(phrase);
    };

    readonly audio = (frame: Float32Array): void => {
        const phrase = this.open;
        phrase?.spoken.push(frame);
        if (phrase?.sent === undefined) {
            return;
        }
        const room = this.probing(phrase) ? PROBE_SAMPLES - phrase.sent : frame.length;
        const part = frame.length <= room ? frame : frame.subarray(0, room);
        this.host.wire().audio(phrase.id, part);
        phrase.sent += part.length;
        this.probeFull(phrase);
    };

    readonly end = (samples: Float32Array): void => {
        this.host.speaking.value = false;
        const phrase = this.open;
        this.open = undefined;
        if (phrase === undefined) {
            return;
        }
        phrase.endedAt = this.host.now();
        this.settleWords(phrase);
        if (phrase.mode !== `wake` && this.attending !== phrase.id) {
            this.stir(phrase);
        }
        if (phrase.sent !== undefined) {
            // Ended inside its probe, or streamed whole: the wire heard all of it, and these are its samples trimmed.
            phrase.whole = true;
            this.endOnWire(phrase, samples);
            return;
        }
        if (phrase.verdict === `pending`) {
            phrase.full = samples;
        } else {
            this.phrases.delete(phrase.id);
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
        this.phrases.delete(phrase.id);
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
        this.claimNamed(phrase, text);
        if (this.attending === phrase.id || (phrase.mode !== `wake` && !hesitates(text))) {
            const { request, name } = this.guessed(phrase, text);
            this.attend(phrase, request, name);
        }
    };

    readonly final = (id: number, text: string): void => {
        const phrase = this.settle(id);
        if (phrase === undefined) {
            return;
        }
        if (phrase.verdict === `talk`) {
            this.phrases.delete(phrase.id);
            return;
        }
        if (phrase.mode === `wake`) {
            if (phrase.caught) {
                this.phrases.delete(phrase.id);
                this.caughtWhole(phrase, text);
            } else {
                this.probed(phrase, text);
            }
            return;
        }
        this.phrases.delete(phrase.id);
        this.claimNamed(phrase, text);
        const act = (granted: boolean): void => {
            this.letGo(phrase);
            if (granted) {
                this.expected(phrase, text);
                return;
            }
            track(`voice_wake_yielded`, {});
            this.host.missed(`elsewhere`, text.trim());
        };
        if (phrase.claimed === undefined) {
            act(true);
        } else {
            void phrase.claimed.then(act);
        }
    };

    /** One phrase could not be heard: it is let go, and the rest go on. */
    readonly failed = (id: number | undefined): void => {
        const phrase = id === undefined ? undefined : this.settle(id);
        if (phrase === undefined) {
            return;
        }
        this.phrases.delete(phrase.id);
        const words = this.attending === phrase.id ? this.host.addressed.value?.words : undefined;
        this.letGo(phrase);
        // A name was called and this was its request: whatever it was, it is owed to the person that it went nowhere.
        if (words !== undefined || phrase.mode === `called`) {
            this.host.missed(`lost`, words ?? ``);
        }
    };

    /* ---- the gate itself ---- */

    private fresh(mode: WakeMode, openedAt: number): Phrase {
        const phrase: Phrase = {
            id: this.nextId++,
            openedAt,
            endedAt: undefined,
            mode,
            sent: 0,
            spoken: [],
            whole: false,
            caught: false,
            named: false,
            name: undefined,
            shown: ``,
            verdict: `pending`,
        };
        this.phrases.set(phrase.id, phrase);
        return phrase;
    }

    // Only the opening of a phrase in `wake` mode is heard, until it names the agent.
    private probing(phrase: Phrase): boolean {
        return phrase.mode === `wake` && !phrase.caught;
    }

    // A probe at its full length ends on the wire; the phrase goes on being cut locally, for its whole.
    private probeFull(phrase: Phrase): void {
        if (this.probing(phrase) && phrase.sent !== undefined && phrase.sent >= PROBE_SAMPLES) {
            this.endOnWire(phrase, joined(phrase.spoken).subarray(0, PROBE_SAMPLES));
        }
    }

    // A running guess at a probe still streaming: one that calls the agent catches the phrase.
    private guessedProbe(phrase: Phrase, text: string): void {
        // A probe already ended on the wire is decided by its final.
        if (phrase !== this.open || phrase.sent === undefined) {
            return;
        }
        const called = wakeCalled(text, this.host.names());
        if (called === undefined) {
            return;
        }
        track(`voice_wake_heard`, { whole: false, request: called.request !== ``, early: true });
        phrase.caught = true;
        phrase.name = called.name;
        phrase.shown = called.request;
        phrase.verdict = `wake`;
        phrase.claimed = this.host.claim();
        this.attend(phrase, called.request);
        this.host.caught(called.name);
    }

    // The request in a running guess and whom it is said to: less the name, where one was called; the guess before, where the
    // name is all there is of it so far in a caught phrase.
    private guessed(phrase: Phrase, text: string): { readonly request: string; readonly name: string | undefined } {
        if (!phrase.caught) {
            return wakeHeard(text, this.host.names()) ?? { request: text.trim(), name: phrase.name };
        }
        const called = wakeCalled(text, this.host.names());
        if (called !== undefined) {
            phrase.name = called.name;
            phrase.shown = called.request;
        }
        return { request: phrase.shown, name: phrase.name };
    }

    // Begun while a request is expected: one from its first sound where the sandbox cannot say yet whether anyone spoke, and
    // from its first word where it can.
    private expect(phrase: Phrase): void {
        if (this.host.ready()) {
            this.stir(phrase);
        } else {
            this.attend(phrase, ``);
        }
    }

    private stir(phrase: Phrase): void {
        this.still();
        this.stirred = phrase.id;
        this.host.stirring.value = true;
        this.stopStir = this.host.after(STIR_MS, () => {
            this.still();
            // Over, and still not heard back: a busy sandbox, so it is shown as being written down until it says who spoke.
            if (phrase !== this.open && this.phrases.has(phrase.id)) {
                this.attend(phrase, ``);
            }
        });
    }

    private still(): void {
        this.stopStir();
        this.stirred = undefined;
        this.host.stirring.value = false;
    }

    private attend(phrase: Phrase, words: string, name = phrase.name): void {
        this.still();
        this.attending = phrase.id;
        this.host.addressed.value = { words, settled: phrase !== this.open, name };
    }

    private settleWords(phrase: Phrase): void {
        if (this.attending === phrase.id && this.host.addressed.value !== undefined) {
            this.host.addressed.value = { ...this.host.addressed.value, settled: true };
        }
    }

    // The phrase is not being spoken to the agent any more: its words were handed on, or it was not for it after all.
    private letGo(phrase: Phrase): void {
        if (this.stirred === phrase.id) {
            this.still();
        }
        if (this.attending === phrase.id) {
            this.attending = undefined;
            this.host.addressed.value = undefined;
        }
    }

    // The phrases that followed closely on `phrase`, now known to be said to the agent: each is more of it, `next` for the
    // first and `adding` from there.
    private carryOn(phrase: Phrase, next: WakeMode): void {
        let endedAt = phrase.endedAt;
        let mode = next;
        const later = [...this.phrases.values()].filter(({ openedAt }) => openedAt > phrase.openedAt).toSorted((a, b) => a.openedAt - b.openedAt);
        for (const after of later) {
            if (endedAt === undefined || after.mode !== `wake` || after.verdict !== `pending` || after.openedAt - endedAt > CARRY_ON_MS) {
                return;
            }
            after.mode = mode;
            after.name = phrase.name;
            after.claimed = phrase.claimed;
            this.attend(after, ``);
            if (after.sent === undefined && !after.whole) {
                this.hearWhole(after);
            }
            mode = `adding`;
            endedAt = after.endedAt;
        }
    }

    // A caught phrase's final: the name and the request, once this device holds the wake, or talk after all.
    private caughtWhole(phrase: Phrase, text: string): void {
        const heard = wakeCalled(text, this.host.names(), true);
        const called = heard ?? wakeKept(text, phrase.shown) ?? (phrase.named ? { request: text.trim() } : undefined);
        if (called === undefined) {
            this.host.heard(text, `talk`);
            this.letGo(phrase);
            track(`voice_wake_retracted`, {});
            this.host.missed(`misheard`, text.trim());
            return;
        }
        phrase.name = heard?.name ?? phrase.name;
        this.host.heard(text, called.request === `` ? `name` : `request`, phrase.name);
        this.carryOn(phrase, called.request === `` ? `called` : `adding`);
        void (phrase.claimed ?? Promise.resolve(true)).then((granted) => {
            this.letGo(phrase);
            this.granted(granted, phrase, called.request, true);
        });
    }

    private endOnWire(phrase: Phrase, samples: Float32Array): void {
        phrase.sent = undefined;
        this.awaits(phrase.id);
        this.host.wire().end(phrase.id, samples);
    }

    private awaits(id: number): void {
        this.awaited.add(id);
        this.host.hearing.value = this.awaited.size;
    }

    private settle(id: number): Phrase | undefined {
        this.awaited.delete(id);
        this.host.hearing.value = this.awaited.size;
        return this.phrases.get(id);
    }

    // The name said again in the middle of an exchange is claimed like any other: another device of the person's hears a wake
    // there, and takes one this device does not claim to have heard (the sandbox's `createWakeClaims`).
    private claimNamed(phrase: Phrase, text: string): void {
        if (phrase.claimed === undefined && wakeHeard(text, this.host.names()) !== undefined) {
            phrase.claimed = this.host.claim();
        }
    }

    // A phrase opened while a request was expected: all of it is the request, less the name if it was said again.
    private expected({ mode, name }: Phrase, text: string): void {
        if (hesitates(text)) {
            // A cough, a door, a "hmm": nobody asked for anything, so what was expected still is.
            this.host.heard(text, `talk`);
            return;
        }
        const called = wakeHeard(text, this.host.names());
        const request = called === undefined ? text.trim() : called.request;
        if (request === ``) {
            this.host.heard(text, `name`, called?.name);
            this.host.called(false, called?.name);
            return;
        }
        this.host.heard(text, `request`);
        this.host.request({ text: request, via: called === undefined ? mode : `wake`, name: called?.name ?? name });
    }

    // A probe's words: talk to let go, or the name, which is claimed and then heard whole.
    private probed(phrase: Phrase, text: string): void {
        const called = wakeCalled(text, this.host.names(), phrase.whole);
        this.host.heard(text, called === undefined ? `talk` : called.request === `` ? `name` : `request`, called?.name);
        if (called === undefined) {
            phrase.verdict = `talk`;
            phrase.full = undefined;
            // One still being spoken is forgotten when it ends.
            if (phrase !== this.open) {
                this.phrases.delete(phrase.id);
            }
            return;
        }
        track(`voice_wake_heard`, { whole: phrase.whole, request: called.request !== `` });
        phrase.verdict = `wake`;
        phrase.name = called.name;
        phrase.claimed = this.host.claim();
        this.attend(phrase, called.request);
        if (!phrase.whole) {
            this.host.caught(called.name);
            this.hearWhole(phrase);
            return;
        }
        this.phrases.delete(phrase.id);
        this.carryOn(phrase, called.request === `` ? `called` : `adding`);
        void phrase.claimed.then((granted) => {
            this.letGo(phrase);
            this.granted(granted, phrase, called.request, false);
        });
    }

    private granted(granted: boolean, { name }: Phrase, request: string, announced: boolean): void {
        if (!granted) {
            track(`voice_wake_yielded`, {});
            this.host.missed(`elsewhere`, request);
            return;
        }
        if (request === ``) {
            this.host.called(announced, name);
            return;
        }
        this.host.request({ text: request, via: `wake`, name });
    }

    // A phrase whose probe was cut before anyone knew it was said to the agent, heard again from its start as a phrase of
    // its own on the wire: streaming on from here while it is still being spoken, so its words go on appearing.
    private hearWhole(phrase: Phrase): void {
        const whole = this.fresh(phrase.mode, phrase.openedAt);
        whole.name = phrase.name;
        whole.endedAt = phrase.endedAt;
        whole.claimed = phrase.claimed;
        whole.caught = phrase.mode === `wake`;
        whole.named = whole.caught;
        whole.verdict = `wake`;
        this.phrases.delete(phrase.id);
        if (this.attending === phrase.id) {
            this.attending = whole.id;
        }
        const samples = phrase.full ?? joined(phrase.spoken);
        const wire = this.host.wire();
        wire.begin(whole.id, samples);
        if (phrase === this.open) {
            whole.sent = samples.length;
            whole.spoken.push(samples);
            this.open = whole;
            return;
        }
        whole.whole = true;
        whole.sent = undefined;
        this.awaits(whole.id);
        wire.end(whole.id, samples);
        // The wire carries one phrase at a time, and this one took the place of the one being spoken: that one starts over.
        if (this.open?.sent !== undefined) {
            const spoken = joined(this.open.spoken);
            wire.begin(this.open.id, spoken);
            this.open.sent = spoken.length;
        }
    }
}
