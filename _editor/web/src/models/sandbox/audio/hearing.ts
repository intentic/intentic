import { type AudioSource, type ListeningSession, parseAudioSourceRef } from "@intentic/sandbox-contract/schemas/audio";
import type { AudioWatchFrame } from "@intentic/sandbox-contract/schemas/audio-sessions";
import { formatClock, formatElapsed } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { IconName } from "@intentic/ui/icons";

// WHAT IS BEING HEARD, AS THE EDITOR SAYS IT (2026-12-01): the listening indicator's list and the device page's marks,
// out of the frame `audio.watch` sends. A session is a transcription someone started; a stream is a source a program
// here reads raw (`host-audio record`, a PulseAudio recorder), which shows "listening" on the computer just the same
// and so is listed too, without a stop, since nothing in the editor owns it. Pure: the frame comes in, the words go out.

export type Hearing =
    | { readonly kind: `session`; readonly ref: string; readonly device: string; readonly label: string; readonly session: ListeningSession }
    | { readonly kind: `stream`; readonly ref: string; readonly device: string; readonly label: string; readonly since?: string | undefined; readonly readers: number };

export const running = (session: ListeningSession): boolean => session.state !== `stopped`;

const deviceOf = (ref: string): string => parseAudioSourceRef(ref)?.device ?? ref;

/** A source's own kind of sound in a word or two, for a ref no session or listing has named: `Sound it plays`, and one
 * output or microphone with its endpoint after it, `Microphone (usb-microphone-3f2a1c)`. */
export const sourceWords = (ref: string): string => {
    const source = parseAudioSourceRef(ref)?.source ?? ``;
    const [kind = ``, endpoint] = source.split(`:`);
    if (kind === `output` || kind === `mic`) {
        const words = t(kind === `output` ? `sandbox.listening.output` : `sandbox.listening.mic`);
        return endpoint === undefined ? words : `${words} (${endpoint})`;
    }
    return t(`sandbox.listening.program`, { pid: source.replace(/^app:/u, ``) });
};

/** Whether a source follows the computer's default output or microphone (`output`, `mic`) rather than naming one device
 * (`output:<endpoint>`, `mic:<endpoint>`) or a program. */
export const followsDefault = (source: Pick<AudioSource, `source`>): boolean => source.source === `output` || source.source === `mic`;

/** The glyph a source is drawn with: the speaker for what a computer plays, the microphone, the tiles of a program. */
export const sourceIcon = (kind: AudioSource[`kind`]): IconName => {
    switch (kind) {
        case `output`:
            return `volume-up`;
        case `mic`:
            return `microphone`;
        case `app`:
            return `th-large`;
    }
};

/** The kind of a ref, read off its source id: `output` and `output:<endpoint>` are outputs, `mic` and `mic:<endpoint>`
 * microphones. */
export const kindOf = (ref: string): AudioSource[`kind`] => {
    const kind = (parseAudioSourceRef(ref)?.source ?? ``).split(`:`)[0];
    return kind === `output` || kind === `mic` ? kind : `app`;
};

/**
 * Everything being heard now, newest session first, then the sources read raw. A source a session hears and something
 * else reads too is listed twice, since stopping the session leaves the computer listening for the other reader.
 */
export const hearingsOf = (frame: AudioWatchFrame | undefined): Hearing[] => {
    if (frame === undefined) {
        return [];
    }
    const sessions = frame.sessions.filter(running);
    const perRef = new Map<string, number>();
    for (const session of sessions) {
        perRef.set(session.source, (perRef.get(session.source) ?? 0) + 1);
    }
    const streams = frame.live.flatMap((live) => {
        const readers = live.readers - (perRef.get(live.ref) ?? 0);
        return readers > 0 ? [{ kind: `stream` as const, ref: live.ref, device: deviceOf(live.ref), label: sourceWords(live.ref), since: live.since, readers }] : [];
    });
    return [...sessions.map((session) => ({ kind: `session` as const, ref: session.source, device: deviceOf(session.source), label: session.label, session })), ...streams];
};

/** `rog — Speakers`: the computer, then what of it is heard. */
export const hearingName = (hearing: Pick<Hearing, `device` | `label`>): string => `${hearing.device} — ${hearing.label}`;

/** What the indicator says after "Listening": the one source by name, several as a count. */
export const hearingSummary = (hearings: readonly Hearing[]): string => {
    const [only] = hearings;
    if (only !== undefined && hearings.length === 1) {
        return hearingName(only);
    }
    return t(`sandbox.listening.count`, { count: hearings.length }, hearings.length);
};

/** The running session on each ref, for marking a source live. */
export const sessionsByRef = (frame: AudioWatchFrame | undefined): ReadonlyMap<string, ListeningSession> =>
    new Map((frame?.sessions ?? []).filter(running).map((session) => [session.source, session]));

/** The sources of one computer, which the sandbox names by its connections and its card. */
export const sourcesOf = (sources: readonly AudioSource[], names: ReadonlySet<string>): AudioSource[] => sources.filter((source) => names.has(source.device));

/** A session's state when it is not simply listening: starting, or waiting for a dropped stream to come back. */
const stateWords = (session: ListeningSession): string | undefined => {
    switch (session.state) {
        case `starting`:
            return t(`sandbox.listening.starting`);
        case `reconnecting`:
            return t(`sandbox.listening.reconnecting`);
        case `listening`:
        case `stopped`:
            return undefined;
    }
};

/**
 * A running session's facts after who started it: its state when it is not plain listening, how long it has run, when
 * it stops by itself, and whether its sound is kept. `12m · stops at 16:00 · recording sound`.
 */
export const sessionFacts = (session: ListeningSession, now: number): string[] => {
    const started = Date.parse(session.startedAt);
    const ends = Date.parse(session.endsAt);
    const state = stateWords(session);
    return [
        ...(state === undefined ? [] : [state]),
        formatElapsed((now - started) / 1000),
        t(`sandbox.listening.stopsAt`, { time: formatClock(ends) }),
        ...(session.recordingPath === undefined ? [] : [t(`sandbox.listening.recording`)]),
    ];
};
