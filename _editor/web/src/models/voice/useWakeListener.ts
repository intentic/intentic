import { sleep } from "@intentic/base/async";
import type { SpeechStatus } from "@intentic/sandbox-contract/schemas/speech";
import { type Poll, usePoll } from "@intentic/ui/async";
import { computed, type ComputedRef, effectScope, ref, shallowRef } from "vue";
import { track } from "../../app/analytics";
import { reloadOnHotUpdate } from "../../app/hotReload";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { onScreen } from "../../workbench/window/onScreen";
import { createFrameTimers, type FrameTimers } from "./frameTimers";
import { onMicsChanged } from "./micChoice";
import { openSpeechLink, type SpeechLink, type SpeechLinkEvents } from "./speechLink";
import { voiceUnsupported } from "./useVoiceInput";
import { createSegmenter, type Segmenter, SPEECH_START_LEVEL } from "./voiceAudio";
import { type Addressed, type HeardVerdict, PhraseGate, type WakeMiss, type WakeMode, type WakeRequest } from "./phraseGate";
import { type OpenWakeMic, openWakeMic, type WakeMic } from "./wakeMic";
import { playWakeSound, type WakeSound, wakeSoundMs } from "./wakeSounds";

export type { Addressed, HeardVerdict, WakeMode, WakeRequest } from "./phraseGate";

// LISTENING FOR THE ROLES' NAMES (wakeNames.ts), on a device whose reader switched it on: the microphone stays open, the silence
// segmenter (voiceAudio.ts) cuts what it hears into phrases, and only a phrase that calls one of them becomes a request
// (phraseGate.ts). Hearing is this sandbox's own model, the one dictation uses, over the same live wire (speechLink.ts),
// with its running guesses, which name the agent while the person is still speaking (`addressed`). Nothing heard is kept.
//
// READY BEFORE IT IS CALLED (2026-12-26). The wire was dialled, and the model loaded, by the first phrase after a quiet
// spell: on a busy sandbox "Leon" was answered 12, 19 and 58 seconds later, with nothing on screen to say why. It is dialled
// as listening starts and kept for as long as it lasts, which is what keeps the model loaded on the sandbox (`for=wake`,
// speech.routes.ts), and `readiness` says where that stands whenever it is not `ready`.
//
// What a phrase means is decided when it opens, by the listener's mode:
// - `wake`: listening for the names. "Leon, fix the build" is a request; "Leon" alone moves to `called`.
// - `called`: a name was said on its own, so the next phrase (within CALLED_MS) is its request, name or not.
// - `adding`: a request is on the card (wakeDelivery.ts), so the next phrase is more of it, or a word to the card.
// - `following`: an answer was just given (the delivery says so: wakeDelivery.ts), so the next phrase within the window
//   goes on without the name, as a person answers back.
// One window per browser listens (a Web Lock), and one device per person acts on a wake (POST /speech/wake): every
// device in earshot hears the same "Leon".

/** How long after the name alone the next phrase is taken as the request. */
export const CALLED_MS = 8000;
/** How long after an answer the person may answer back without the name. */
export const FOLLOWING_MS = 8000;
/** How long after a question put to them: they have to make up their mind first. */
export const ANSWERING_MS = 20_000;
/** How long the card's last word stays when what was said went nowhere (`missed`). */
export const MISSED_SHOWN_MS = 5000;
/** Someone still speaking as a window closes keeps it open by this much at a time. */
const STILL_SPEAKING_MS = 1000;
/** And a sound with no word in it by this much at the most: a song would keep it open for good. */
const STRETCH_MAX_MS = 6000;
/** How long someone may have spoken to a sandbox that cannot hear yet before they are told so: one that lost its wire for a moment is back sooner. */
const HELD_AFTER_MS = 2000;
/** A sandbox that could not be reached at all is asked again after this. */
const REDIAL_MS = 15_000;
/** A running microphone hands over frames many times a second; none for this long is one that died without saying so. */
const DEAD_MIC_MS = 8000;
/** A phrase not heard back for this long on a ready sandbox went into a dead socket. */
const DEAD_WIRE_MS = 20_000;
/** How long a mic that opened waits to run before the listener says it needs a click. */
const BLOCKED_AFTER_MS = 1500;
/** How long this device keeps the person's other devices off a wake it acted on: the exchange that usually follows. */
export const WAKE_HOLD_MS = 2 * 60_000;

const ENABLED_KEY = `intentic.wake.on`;
const PAUSED_KEY = `intentic.wake.pausedUntil`;
const DEVICE_KEY = `intentic.wake.device`;
const LOCK_NAME = `intentic.wake`;

/**
 * Where listening stands:
 * - `off`: not switched on here, or paused, or no role has a name to listen for.
 * - `unsupported`: this page can never capture (insecure, a policy withholding the microphone, an old browser).
 * - `elsewhere`: another window of this browser is the one listening.
 * - `starting`: the microphone is opening (its permission prompt included).
 * - `blocked`: the microphone is open but the browser waits for a click on the page before any sound runs.
 * - `listening`: hearing.
 * - `failed`: stopped on `error`.
 */
export type WakePhase = `off` | `unsupported` | `elsewhere` | `starting` | `blocked` | `listening` | `failed`;
/** `needs-rebuild`: a sandbox that cannot hear at all. */
export type WakeError = `mic-blocked` | `no-mic` | `needs-rebuild`;

/**
 * Whether the sandbox could hear a phrase right now. The microphone is open whatever this says, and what is said meanwhile
 * is held and written down once it can.
 * - `connecting`: the wire is being dialled, or again after it dropped.
 * - `downloading`: the model is on its way to the sandbox, `share` (0…1) of it so far.
 * - `loading`: the model is on disk and going into memory.
 * - `ready`: heard at once.
 * - `failed`: the model could not be fetched.
 */
export type WakeReadiness =
    { readonly state: `connecting` | `loading` | `ready` | `failed` } | { readonly state: `downloading`; readonly share: number | undefined };

/** Words said to the agent that went nowhere, for the card to say so: `timeout` is the name with nothing after it. */
export interface MissedWake {
    readonly why: WakeMiss | `timeout`;
    readonly words: string;
}

const readinessOf = (status: SpeechStatus): WakeReadiness => {
    switch (status.model) {
        case `ready`:
            return { state: status.loaded === false ? `loading` : `ready` };
        case `failed`:
            return { state: `failed` };
        case `absent`:
        case `downloading`:
            return {
                state: `downloading`,
                share: status.total === undefined || status.total === 0 ? undefined : Math.min(1, (status.received ?? 0) / status.total),
            };
    }
};

// What the wake listener asks of the segmenter over dictation's defaults: bars that follow the room, room for a name as
// short as "Leon", more of what came before the first loud frame (a soft L is most of it), and pauses by what is being said.
const SEGMENTER = { adaptive: true, minSpeechMs: 160, prerollMs: 450 } as const;

/**
 * The last phrase the model wrote down and what it came to, so the person can tell "it did not hear me" from "it heard
 * something else". Held in this window's memory for the Voice settings to show: never stored, never sent anywhere.
 */
export interface LastHeard {
    readonly text: string;
    readonly verdict: HeardVerdict;
    /** The name it was taken for, where it was one. */
    readonly name: string | undefined;
    readonly at: number;
}

/** The seams a test replaces. */
export interface WakeDeps {
    readonly openMic: OpenWakeMic;
    readonly openLink: (lang: string, names: readonly string[], events: SpeechLinkEvents) => SpeechLink;
    /** Claims a wake for this device, keeping its other devices off for `holdMs`; false when another device holds it. */
    readonly claim: (device: string, holdMs: number) => Promise<boolean>;
    /** Calls `held` once this window is the one that listens, and lets go when `signal` aborts. */
    readonly lock: (held: () => void, signal: AbortSignal) => void;
    readonly storage: Pick<Storage, `getItem` | `setItem` | `removeItem`> | undefined;
    readonly now: () => number;
    readonly lang: () => string;
    readonly supported: () => boolean;
    readonly sound: (sound: WakeSound) => void;
    /** Waits for the next press or key on the page, which is what lets a browser start sound; returns the way to stop. */
    readonly onGesture: (listener: () => void) => () => void;
    /** Calls back when a microphone is plugged in or out; returns the way to stop. */
    readonly onMics: (changed: () => void) => () => void;
    /** Looks every `everyMs` while started, and at once when the window is come back to. */
    readonly poll: (everyMs: number, look: () => void) => Pick<Poll, `start` | `stop`>;
}

const mintDevice = (): string => Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(36).padStart(2, `0`)).join(``);

class Listener {
    readonly enabled = ref(false);
    /** The names listened for, the one that answers for everything unnamed first; undefined until they are read. */
    readonly names = shallowRef<readonly string[]>();
    readonly phase = ref<WakePhase>(`off`);
    readonly mode = ref<WakeMode>(`wake`);
    /** Until when the mode holds (epoch ms), for a `called` or `following` window, and how long that was in all. */
    readonly modeUntil = ref<number>();
    readonly modeSpan = ref<number>();
    readonly pausedUntil = ref<number>();
    readonly error = ref<WakeError>();
    /** The microphone's level, 0…1, while it hears. */
    readonly level = ref(0);
    /** A phrase is being spoken into it now. */
    readonly speaking = ref(false);
    /** Phrases sent and not heard back yet. */
    readonly hearing = ref(0);
    /** The person is speaking to the agent now, and what they have said to it so far (phraseGate.ts). */
    readonly addressed = shallowRef<Addressed>();
    /** A sound while something is expected of them, with no word heard in it yet: they may be about to speak. */
    readonly stirring = ref(false);
    readonly readiness = shallowRef<WakeReadiness>({ state: `connecting` });
    /** Someone spoke while the sandbox could not hear yet: their words are held, and written down once it can. */
    readonly held: ComputedRef<boolean> = computed(() => this.unheard.value && this.late.value);
    private readonly unheard: ComputedRef<boolean> = computed(() => this.readiness.value.state !== `ready` && (this.speaking.value || this.hearing.value > 0));
    // `unheard` for long enough to say so.
    private readonly late = ref(false);
    private unheardSince: number | undefined;
    /** The last words said to the agent that went nowhere, for a moment. */
    readonly missed = shallowRef<MissedWake>();
    // The name last called.
    private readonly lastCalled = ref<string>();
    /** Whose name the exchange under way is with; between exchanges, the first of them, and "" where nobody has a name. */
    readonly word: ComputedRef<string> = computed(() => {
        const engaged = this.mode.value !== `wake` || this.addressed.value !== undefined || this.missed.value !== undefined;
        return this.addressed.value?.name ?? (engaged ? this.lastCalled.value : undefined) ?? this.names.value?.[0] ?? ``;
    });
    /** How loud (RMS, 0…1) a sound has to be right now to be heard as speech. */
    readonly opensAt = ref(SPEECH_START_LEVEL);
    /** The open microphone's name, as the browser gives it; undefined while none is open or it gives none. */
    readonly micLabel = ref<string>();
    readonly lastHeard = ref<LastHeard>();
    private readonly deafFor = shallowRef<ReadonlySet<string>>(new Set());
    /** The microphone is open but deaf: the agent's own voice speaks, a composer took the microphone, a sound plays. */
    readonly deaf: ComputedRef<boolean> = computed(() => this.deafFor.value.size > 0);
    /** What it is deaf for: a composer taking dictation, or a voice speaking out of this page. */
    readonly deafTo: ComputedRef<`dictation` | `voice` | undefined> = computed(() =>
        this.deaf.value ? (this.deafFor.value.has(`hands-free`) ? `dictation` : `voice`) : undefined,
    );
    /** This device's id, as its wake claims name it. */
    readonly device: string;

    private handler: ((request: WakeRequest) => void) | undefined;
    private lockAbort: AbortController | undefined;
    private mic: WakeMic | undefined;
    private segmenter: Segmenter | undefined;
    private link: SpeechLink | undefined;
    private stopRedial: () => void = () => {};
    private stopMode: () => void = () => {};
    private stopMissed: () => void = () => {};
    private pauseTimer: ReturnType<typeof setTimeout> | undefined;
    private releaseGesture: (() => void) | undefined;
    private releaseMics: (() => void) | undefined;
    private readonly watchdog: ReturnType<WakeDeps[`poll`]>;
    private frameAt = 0;
    private answeredAt = 0;
    // Until when one of the listener's own sounds plays (epoch ms): what the microphone hears meanwhile opens no phrase.
    private soundUntil = 0;
    private readonly timers: FrameTimers;
    // Each start's own generation: an arm that resolves after a stop speaks for nobody.
    private generation = 0;
    // Whether the window this runs in listens at all (WakeListener.vue starts it): a surface that only reads where
    // listening stands (the status bar, the settings) never opens a microphone by asking.
    private started = false;
    private readonly gate: PhraseGate;

    constructor(private readonly deps: WakeDeps) {
        const stored = (key: string): string | null => deps.storage?.getItem(key) ?? null;
        this.readStored();
        this.timers = createFrameTimers(deps.now);
        this.watchdog = deps.poll(DEAD_MIC_MS / 2, this.look);
        this.device = stored(DEVICE_KEY) ?? mintDevice();
        deps.storage?.setItem(DEVICE_KEY, this.device);
        this.gate = new PhraseGate({
            mode: () => this.mode.value,
            names: () => this.names.value ?? [],
            name: () => this.lastCalled.value,
            now: deps.now,
            after: this.after,
            ready: () => this.readiness.value.state === `ready`,
            wire: this.wire,
            claim: () => deps.claim(this.device, WAKE_HOLD_MS),
            request: (request) => {
                // What was expected has come: the next phrase needs the name again, unless whoever takes this says otherwise.
                this.setMode(`wake`);
                this.lastCalled.value = request.name ?? this.lastCalled.value;
                this.handler?.(request);
            },
            called: this.called,
            caught: (name) => {
                this.lastCalled.value = name;
                this.missed.value = undefined;
                this.sound(`heard`);
            },
            missed: (why, words) => this.miss(why, words),
            heard: (text, verdict, name) => {
                this.lastHeard.value = { text: text.trim(), verdict, name, at: deps.now() };
            },
            speaking: this.speaking,
            hearing: this.hearing,
            addressed: this.addressed,
            stirring: this.stirring,
        });
    }

    /* ---- what the shell and the delivery call ---- */

    /** Listens from this window from now on, whenever listening is wanted. */
    readonly start = (): void => {
        this.started = true;
        this.sync();
    };

    /** Listens from this window no more, however listening is set, until started again. */
    readonly leave = (): void => {
        this.started = false;
        this.stop(`off`);
    };

    /** Listens for these names from now on, the first of them the one that answers for everything unnamed. */
    readonly listenFor = (names: readonly string[]): void => {
        if (this.names.value?.length === names.length && names.every((name, at) => name === this.names.value?.[at])) {
            return;
        }
        this.names.value = names;
        // The sandbox listens for them by ear, so it is told the new ones.
        this.reset();
        this.sync();
    };

    /** Takes up what another window of this browser switched (its storage changed under this one). */
    readonly reload = (): void => {
        this.readStored();
        this.sync();
    };

    /** Switches listening on or off on this device (a press: the gesture that lets sound start). */
    readonly setEnabled = (on: boolean): void => {
        this.enabled.value = on;
        if (on) {
            this.deps.storage?.setItem(ENABLED_KEY, `1`);
            // Switching on is also coming back from a pause or a failure.
            this.clearPause();
            if (this.phase.value === `failed`) {
                this.phase.value = `off`;
            }
        } else {
            this.deps.storage?.removeItem(ENABLED_KEY);
        }
        track(on ? `voice_wake_on` : `voice_wake_off`, {});
        this.sync();
    };

    readonly pause = (minutes: number): void => {
        const until = this.deps.now() + minutes * 60_000;
        clearTimeout(this.pauseTimer);
        this.pausedUntil.value = until;
        this.deps.storage?.setItem(PAUSED_KEY, String(until));
        this.pauseTimer = setTimeout(this.resume, minutes * 60_000);
        this.sync();
    };

    readonly resume = (): void => {
        this.clearPause();
        this.sync();
    };

    /** Deaf for `reason` while `on`; heard again once no reason is left. */
    readonly rest = (reason: string, on: boolean): void => {
        if (this.deafFor.value.has(reason) === on) {
            return;
        }
        const next = new Set(this.deafFor.value);
        if (on) {
            next.add(reason);
            // What was being said as it went deaf is not a phrase anybody meant for it.
            this.segmenter?.discard();
            this.level.value = 0;
        } else {
            next.delete(reason);
        }
        this.deafFor.value = next;
    };

    /** The next phrase within `ms` goes on without the name. */
    readonly follow = (ms: number): void => this.setMode(`following`, ms);
    /** A request is on the card: the next phrase is more of it, or a word to the card, for `ms` or until told otherwise. */
    readonly addTo = (ms?: number): void => this.setMode(`adding`, ms);
    /** Calls `run` in `ms`, on time however far in the background this page is (frameTimers.ts); returns the way to call it off. */
    readonly after = (ms: number, run: () => void): (() => void) => this.timers.after(ms, run);
    /** The next phrase is a request, as after the name alone ("Leon, new session" and nothing yet to put in it). */
    readonly expectRequest = (): void => this.called(false, this.lastCalled.value);
    /** Back to listening for the name alone. */
    readonly listenForName = (): void => this.setMode(`wake`);
    /** Holds the person's other devices off this exchange for `ms`. */
    readonly hold = (ms: number): void => void this.deps.claim(this.device, ms);

    /** Opens the microphone again, on the one now picked (micChoice.ts), when this window is the one listening. */
    readonly reopen = (): void => {
        if (!this.started || this.phase.value === `off` || this.phase.value === `unsupported`) {
            return;
        }
        this.stop(`off`);
        this.sync();
    };

    /** Drops what is in flight and the wire: the sandbox changed under it, or the names did. */
    readonly reset = (): void => {
        this.segmenter?.discard();
        this.closeLink();
        this.setMode(`wake`);
        if (this.phase.value === `listening`) {
            this.wire();
        }
    };

    readonly onRequest = (handler: (request: WakeRequest) => void): void => {
        this.handler = handler;
    };

    /** Plays one of the listener's sounds; what the microphone hears while it plays opens no phrase, and is not lost. */
    readonly sound = (which: WakeSound): void => {
        this.soundUntil = this.deps.now() + wakeSoundMs(which);
        this.deps.sound(which);
    };

    readonly dispose = (): void => {
        clearTimeout(this.pauseTimer);
        this.stop(`off`);
    };

    /* ---- the wire ---- */

    private readonly wire = (): SpeechLink => {
        this.link ??= this.deps.openLink(this.deps.lang(), this.names.value ?? [], {
            status: (status) => {
                this.readiness.value = readinessOf(status);
            },
            dropped: () => {
                this.readiness.value = { state: `connecting` };
            },
            partial: (id, text) => this.gate.partial(id, text),
            final: (id, text) => {
                this.answeredAt = this.deps.now();
                this.gate.final(id, text);
            },
            failed: (id, failure) => {
                if (failure === `phrase`) {
                    this.gate.failed(id);
                } else if (failure === `unprovisioned`) {
                    this.fail(`needs-rebuild`);
                } else {
                    this.redialLater();
                }
            },
        });
        return this.link;
    };

    // The sandbox did not answer at all (asleep, restarting, the network gone): listening stands, and it is asked again.
    private redialLater(): void {
        this.readiness.value = { state: `connecting` };
        this.stopRedial();
        this.stopRedial = this.timers.after(REDIAL_MS, () => {
            this.closeLink();
            if (this.phase.value === `listening`) {
                this.wire();
            }
        });
    }

    private closeLink(): void {
        this.stopRedial();
        this.link?.close();
        this.link = undefined;
        this.readiness.value = { state: `connecting` };
        this.gate.reset();
    }

    private miss(why: MissedWake[`why`], words: string): void {
        this.stopMissed();
        this.missed.value = { why, words };
        this.stopMissed = this.timers.after(MISSED_SHOWN_MS, () => {
            this.missed.value = undefined;
        });
        // Another device answered out loud already.
        if (why !== `elsewhere`) {
            this.sound(`dropped`);
        }
    }

    /* ---- modes ---- */

    private setMode(next: WakeMode, ms?: number): void {
        this.stopMode();
        this.mode.value = next;
        this.modeSpan.value = ms;
        this.modeUntil.value = ms === undefined ? undefined : this.deps.now() + ms;
        this.stopMode = ms === undefined ? () => {} : this.timers.after(ms, () => this.modeEnded(next, 0));
    }

    private modeEnded(ended: WakeMode, stretched: number): void {
        // Someone is speaking, or was a moment ago: their phrase was begun inside the window and keeps it open.
        const spokenTo = this.addressed.value !== undefined;
        if (spokenTo || ((this.speaking.value || this.stirring.value) && stretched < STRETCH_MAX_MS)) {
            this.stopMode = this.timers.after(STILL_SPEAKING_MS, () => this.modeEnded(ended, spokenTo ? stretched : stretched + STILL_SPEAKING_MS));
            return;
        }
        this.setMode(`wake`);
        if (ended === `called`) {
            this.miss(`timeout`, ``);
        }
    }

    // `announced`: a running guess already caught the name and said so (phraseGate.ts), so the sound is not played twice.
    private readonly called = (announced: boolean, name: string | undefined): void => {
        this.lastCalled.value = name ?? this.lastCalled.value;
        this.missed.value = undefined;
        if (!announced) {
            this.sound(`heard`);
        }
        this.setMode(`called`, CALLED_MS);
        this.hold(CALLED_MS + WAKE_HOLD_MS);
    };

    /* ---- the microphone ---- */

    private readonly heardFrame = (samples: Float32Array): void => {
        this.frameAt = this.deps.now();
        this.timers.tick();
        this.unheardSince = this.unheard.value ? (this.unheardSince ?? this.frameAt) : undefined;
        this.late.value = this.unheardSince !== undefined && this.frameAt - this.unheardSince >= HELD_AFTER_MS;
        if (this.phase.value !== `listening` || this.segmenter === undefined) {
            return;
        }
        if (this.deaf.value) {
            this.level.value = 0;
            return;
        }
        this.level.value = this.segmenter.push(samples, this.frameAt < this.soundUntil);
        // Rounded, so a bar that follows the room moves whoever draws it only when it moved enough to see.
        this.opensAt.value = Math.round(this.segmenter.opensAt() * 1000) / 1000;
    };

    // What dies without a word: a microphone whose frames stop (a laptop back from sleep, a driver reset), and a socket the
    // other end of which is gone. Each is opened again rather than left listening to nothing.
    private readonly look = (): void => {
        const now = this.deps.now();
        if (this.phase.value !== `listening`) {
            return;
        }
        if (now - this.frameAt > DEAD_MIC_MS) {
            track(`voice_wake_revived`, { what: `mic` });
            this.reopen();
            return;
        }
        if (this.hearing.value === 0 || this.readiness.value.state !== `ready`) {
            this.answeredAt = now;
        } else if (now - this.answeredAt > DEAD_WIRE_MS) {
            track(`voice_wake_revived`, { what: `wire` });
            if (this.addressed.value !== undefined) {
                this.miss(`lost`, this.addressed.value.words);
            }
            this.closeLink();
            this.wire();
        }
    };

    private fail(code: WakeError): void {
        this.error.value = code;
        track(`voice_wake_failed`, { code });
        this.stop(`failed`);
    }

    private stop(to: WakePhase): void {
        this.generation += 1;
        this.lockAbort?.abort();
        this.lockAbort = undefined;
        this.watchdog.stop();
        this.releaseGesture?.();
        this.releaseGesture = undefined;
        this.releaseMics?.();
        this.releaseMics = undefined;
        this.segmenter?.discard();
        this.segmenter = undefined;
        this.mic?.close();
        this.mic = undefined;
        this.micLabel.value = undefined;
        this.lastHeard.value = undefined;
        this.stopMissed();
        this.missed.value = undefined;
        this.closeLink();
        this.setMode(`wake`);
        this.level.value = 0;
        this.phase.value = to;
        if (this.error.value === `no-mic` && to === `failed`) {
            // Plugged back in, it is listened to again without a word.
            this.releaseMics = this.deps.onMics(() => this.sync());
        }
    }

    private running(current: number): void {
        if (current !== this.generation || this.phase.value === `listening`) {
            return;
        }
        this.releaseGesture?.();
        this.releaseGesture = undefined;
        this.phase.value = `listening`;
        this.error.value = undefined;
        this.frameAt = this.answeredAt = this.deps.now();
        this.watchdog.start();
        // Dialled now, so the sandbox has its model in memory before anyone says the name.
        this.wire();
        track(`voice_wake_listening`, {});
    }

    // The page has not been clicked since it loaded: the next press anywhere starts the sound.
    private blockedUntilPressed(current: number, opened: WakeMic): void {
        if (current !== this.generation || opened.running()) {
            return;
        }
        this.phase.value = `blocked`;
        this.releaseGesture = this.deps.onGesture(() => {
            // a press the browser still does not count leaves it blocked, waiting for the next.
            void opened.resume().then(
                () => this.running(current),
                () => {},
            );
        });
    }

    private async run(current: number): Promise<void> {
        this.phase.value = `starting`;
        let opened: WakeMic;
        try {
            opened = await this.deps.openMic(this.heardFrame);
        } catch (cause) {
            if (current === this.generation) {
                const name = cause instanceof DOMException ? cause.name : ``;
                this.fail(name === `NotAllowedError` || name === `SecurityError` ? `mic-blocked` : `no-mic`);
            }
            return;
        }
        if (current !== this.generation) {
            opened.close();
            return;
        }
        this.mic = opened;
        this.micLabel.value = opened.label === `` ? undefined : opened.label;
        opened.onLost(() => {
            if (current === this.generation) {
                this.fail(`no-mic`);
            }
        });
        this.segmenter = createSegmenter(this.gate, { ...SEGMENTER, silenceMs: this.gate.pauseMs, maxUtteranceMs: this.gate.maxMs });
        // a context the browser will not start yet is the `blocked` phase, not a failure.
        void opened.resume().then(
            () => this.running(current),
            () => {},
        );
        if (opened.running()) {
            this.running(current);
            return;
        }
        setTimeout(() => this.blockedUntilPressed(current, opened), BLOCKED_AFTER_MS);
    }

    private readStored(): void {
        const stored = (key: string): string | null => this.deps.storage?.getItem(key) ?? null;
        this.enabled.value = stored(ENABLED_KEY) === `1`;
        clearTimeout(this.pauseTimer);
        const paused = Number(stored(PAUSED_KEY));
        this.pausedUntil.value = Number.isFinite(paused) && paused > this.deps.now() ? paused : undefined;
        if (this.pausedUntil.value !== undefined) {
            this.pauseTimer = setTimeout(this.resume, this.pausedUntil.value - this.deps.now());
        }
    }

    private clearPause(): void {
        clearTimeout(this.pauseTimer);
        this.pausedUntil.value = undefined;
        this.deps.storage?.removeItem(PAUSED_KEY);
    }

    // Brings the microphone in line with what is wanted: on, not paused, a name to listen for, and this page able to hear.
    private sync(): void {
        if (!this.started) {
            return;
        }
        const paused = this.pausedUntil.value !== undefined && this.pausedUntil.value > this.deps.now();
        if (!this.enabled.value || paused || (this.names.value ?? []).length === 0) {
            if (this.phase.value !== `off`) {
                this.stop(`off`);
            }
            return;
        }
        if (!this.deps.supported()) {
            this.phase.value = `unsupported`;
            return;
        }
        if (this.phase.value !== `off` && this.phase.value !== `failed` && this.phase.value !== `unsupported`) {
            return;
        }
        this.generation += 1;
        const current = this.generation;
        this.error.value = undefined;
        this.phase.value = `elsewhere`;
        const controller = new AbortController();
        this.lockAbort = controller;
        this.deps.lock(() => {
            if (current === this.generation) {
                void this.run(current);
            }
        }, controller.signal);
    }
}

export type WakeListener = Pick<
    Listener,
    | `enabled`
    | `start`
    | `leave`
    | `reload`
    | `listenFor`
    | `names`
    | `word`
    | `phase`
    | `mode`
    | `modeUntil`
    | `modeSpan`
    | `pausedUntil`
    | `error`
    | `level`
    | `speaking`
    | `hearing`
    | `addressed`
    | `stirring`
    | `readiness`
    | `held`
    | `missed`
    | `opensAt`
    | `micLabel`
    | `lastHeard`
    | `deaf`
    | `deafTo`
    | `device`
    | `setEnabled`
    | `pause`
    | `resume`
    | `rest`
    | `follow`
    | `addTo`
    | `after`
    | `expectRequest`
    | `listenForName`
    | `hold`
    | `reopen`
    | `reset`
    | `onRequest`
    | `sound`
    | `dispose`
>;

export const createWakeListener = (deps: WakeDeps): WakeListener => new Listener(deps);

/* ---- the page's own seams ---- */

// The wire is kept for hours, so a socket whose other end is gone has to be found out within the pause between two requests.
const WAKE_TIMING = { retryMs: 250, maxRetryMs: 8000, pingMs: 15_000, staleMs: 40_000 } as const;
/** How much later a window nobody sees claims a wake it heard. */
const HIDDEN_CLAIM_MS = 250;

const pageLock: WakeDeps[`lock`] = (held, signal) => {
    if (!(`locks` in navigator)) {
        held();
        return;
    }
    navigator.locks
        .request(LOCK_NAME, { signal }, async () => {
            held();
            await new Promise<void>((resolve) => signal.addEventListener(`abort`, () => resolve(), { once: true }));
        })
        // the request aborts when listening is switched off before this window got its turn, which is the point of the signal.
        .catch(() => {});
};

const pageGesture: WakeDeps[`onGesture`] = (listener) => {
    const options = { capture: true } as const;
    const fire = (): void => listener();
    window.addEventListener(`pointerdown`, fire, options);
    window.addEventListener(`keydown`, fire, options);
    return () => {
        window.removeEventListener(`pointerdown`, fire, options);
        window.removeEventListener(`keydown`, fire, options);
    };
};

const pageStorage = (): WakeDeps[`storage`] => {
    try {
        return localStorage;
    } catch (cause) {
        // A browser that refuses storage (a SecurityError) keeps listening for this page's life alone.
        if (cause instanceof DOMException) {
            return undefined;
        }
        throw cause;
    }
};

const pageWakeDeps = (): WakeDeps => ({
    openMic: openWakeMic,
    openLink: (lang, wakeWords, events) => openSpeechLink(lang, events, { wakeWords, timing: WAKE_TIMING }),
    claim: async (device, holdMs) => {
        // Of two windows hearing one "Leon", the one being looked at claims it first.
        if (!onScreen.value) {
            await sleep(HIDDEN_CLAIM_MS);
        }
        // A claim that could not be asked is held against nobody: act on the wake rather than drop what was said.
        const { granted } = await sandboxRpc.speech.claimWake({ device, holdMs }).catch(() => ({ granted: true }));
        return granted;
    },
    lock: pageLock,
    storage: pageStorage(),
    now: Date.now,
    lang: () => navigator.language,
    supported: () => voiceUnsupported() === undefined,
    sound: playWakeSound,
    onGesture: pageGesture,
    onMics: onMicsChanged,
    // In a scope of its own: the listener outlives whichever surface asked for it first.
    poll: (everyMs, look) =>
        // allow(product-polling): a microphone and a socket that died say nothing, so only a look finds them; ends with listening
        effectScope(true).run(() => usePoll({ everyMs, check: look, immediate: false }))!,
});

// One listener per window, made by the first surface that asks (the shell's WakeListener.vue).
let shared: WakeListener | undefined;
export const useWakeListener = (): WakeListener => (shared ??= createWakeListener(pageWakeDeps()));

// A hot update that re-ran this module (an edit to it or to anything it imports, landing in a dev build) left the old
// listener holding the microphone and the Web Lock with nobody to hand a request to, and the shell's new one waiting on
// that lock for good: "another tab is listening", deaf until a reload, whatever the switch said (hotReload.ts).
reloadOnHotUpdate(import.meta.hot);
