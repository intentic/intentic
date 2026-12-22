// The three sounds the app makes, each on its own switch (tabPreferences.ts). Synthesized rather than
// shipped as files: nothing to download, and nothing that can fail to load at the moment one is wanted. Both are
// played on a sketch of the roneat thung, the low Khmer bamboo xylophone (chimeSound.ts):
// - `asks`: a falling figure. Somebody is at the door, the one sound that means "come here".
// - `finished`: a rising one, quieter. Something resolved; nothing is owed.
// - `alert`: a rising pair, knocked twice. Something is worth a hand only for the next few minutes (shell/alerts/); the one
//   sound that plays although the reader is here.

import { type Phrase, renderPhrase, renderRoom, SPACE } from "./chimeSound";

export type Chime = Phrase;

// One context for the window's life: a browser caps how many a page may open, and one allowed to play stays allowed.
let context: AudioContext | undefined;
let room: AudioBuffer | undefined;
// Rendered phrases, kept: a phrase is a few hundred milliseconds of arithmetic the first time and free after.
const rendered = new Map<Chime, AudioBuffer>();

const audio = (): AudioContext | undefined => {
    // Typed as always there; a browser without Web Audio (or a test page) has none.
    const Audio: typeof AudioContext | undefined = globalThis.AudioContext;
    if (context === undefined && Audio !== undefined) {
        try {
            context = new Audio();
            // allow(silent-catch): A browser may refuse Web Audio; notifications still appear without their optional sound.
        } catch {
            return undefined;
        }
    }
    return context;
};

const buffer = (audioContext: AudioContext, channels: readonly Float32Array[]): AudioBuffer => {
    const made = audioContext.createBuffer(channels.length, channels[0]?.length ?? 1, audioContext.sampleRate);
    channels.forEach((samples, index) => made.getChannelData(index).set(samples));
    return made;
};

const phrase = (audioContext: AudioContext, chime: Chime): AudioBuffer => {
    let made = rendered.get(chime);
    if (made === undefined) {
        made = buffer(audioContext, [renderPhrase(chime, audioContext.sampleRate)]);
        rendered.set(chime, made);
    }
    return made;
};

// The dry phrase, and the same phrase sent through a small room.
const sing = (audioContext: AudioContext, chime: Chime): void => {
    const source = audioContext.createBufferSource();
    source.buffer = phrase(audioContext, chime);
    room ??= buffer(audioContext, renderRoom(audioContext.sampleRate));
    const reverb = audioContext.createConvolver();
    reverb.buffer = room;
    const wet = audioContext.createGain();
    wet.gain.value = SPACE;
    source.connect(audioContext.destination);
    source.connect(reverb).connect(wet).connect(audioContext.destination);
    source.start(audioContext.currentTime + 0.02);
};

/**
 * Plays a chime in this window now. Silent, never throwing, where the browser refuses: a page nobody has clicked since
 * it loaded may not start sound, and a switch pressed in settings is exactly the click that lets it.
 */
export const playChime = async (chime: Chime): Promise<void> => {
    const audioContext = audio();
    if (audioContext === undefined) {
        return;
    }
    if (audioContext.state === `suspended`) {
        // allow(silent-catch): Autoplay restrictions may refuse audio resume; the running-state check below suppresses sound.
        await audioContext.resume().catch(() => undefined);
    }
    if (audioContext.state !== `running`) {
        return;
    }
    sing(audioContext, chime);
};

// Several tabs of the app see the same roster and would all ring at once. The first to claim a chime rings it; the
// rest stay quiet until this much time has passed, which also keeps a burst of news to one sound.
export const CHIME_GAP_MS = 4_000;
const CLAIM_KEY = `intentic.chime-at`;
// An alert takes turns with alerts alone: a chime a moment before it must not be why nobody heard it.
const ALERT_CLAIM_KEY = `intentic.alert-chime-at`;

/** Whether this window may ring `chime` now, given when any window last rang; takes the turn if so. */
export const claimChime = (storage: Pick<Storage, `getItem` | `setItem`>, now: number, chime: Chime = `asks`): boolean => {
    const key = chime === `alert` ? ALERT_CLAIM_KEY : CLAIM_KEY;
    const last = Number(storage.getItem(key) ?? 0);
    if (Number.isFinite(last) && now - last < CHIME_GAP_MS && now >= last) {
        return false;
    }
    storage.setItem(key, String(now));
    return true;
};

const claim = (chime: Chime): boolean => {
    try {
        return claimChime(localStorage, Date.now(), chime);
        // allow(silent-catch): Without storage this window cannot coordinate, so it rings for itself.
    } catch {
        // No storage: this window cannot coordinate, so it rings for itself.
        return true;
    }
};

/** Rings a chime in exactly one window of the app, the claim taken under a lock so two tabs cannot both win it. */
export const ringOnce = async (chime: Chime): Promise<void> => {
    // Typed as always there; a browser older than the Web Locks API has none.
    const locks: LockManager | undefined = navigator.locks;
    // allow(silent-catch): Refused lock acquisition must not produce duplicate notification sounds.
    const won = locks === undefined ? claim(chime) : await locks.request(`intentic.chime`, () => claim(chime)).catch(() => false);
    if (won) {
        await playChime(chime);
    }
};
