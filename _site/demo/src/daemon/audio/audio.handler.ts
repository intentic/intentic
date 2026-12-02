import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { Frames, refuse } from "@intentic/contract-serve";
import type { SandboxHandlerInput } from "@intentic/sandbox-contract/protocol/procedure-types";
import type { AudioSource, ListeningSession, TranscriptSegment } from "@intentic/sandbox-contract/schemas/audio";
import type { AudioWatchFrame, TranscriptRead } from "@intentic/sandbox-contract/schemas/audio-sessions";
import { demoQuiet } from "../../mode";
import { capabilityList } from "../account/capabilities";
import { FEATURED_ID } from "../board/roster";
import type { Doors } from "../doors";

// THE OWNER'S PC'S SOUND, AS THE DEMO SANDBOX HEARS IT (the sandbox's hosts/audio/): what the PC plays, its microphone,
// each of its two outputs and two microphones by name (the default marked), and two programs playing sound, each granted as the PC's card's two hearing switches say (flipped on that card's form,
// written to the capability store, read back here: what it plays on, its microphone off). Every mode but Everything opens
// with nothing heard, so a visitor starts a session from the PC's page; Everything opens with an agent transcribing a call
// in Zoom, as the rail's listening tile and the Sound section draw it. A running session "hears" a scripted meeting, a
// line every few seconds, its next line growing word by word as the running guess, so a transcript grows on screen. Who
// may start one or read a transcript is the routes' floors, held to the tier the demo is read as (floors.ts).

const DEVICE = `ada-pc`;
const SWITCH_LABELS = { hearOutput: `Hear what this computer plays`, hearMic: `Hear its microphone` } as const;
const PROGRAMS = [
    { pid: 9312, process: `Zoom.exe`, label: `Zoom Meetings` },
    { pid: 4120, process: `Spotify.exe`, label: `Spotify` },
] as const;
// Each output and microphone by name, as remoted lists them: the name slugged, then six hex digits of the OS's id.
const ENDPOINTS = [
    { kind: `output`, endpoint: `speakers-realtek-audio-4b1e07`, label: `Speakers (Realtek Audio)`, isDefault: true },
    { kind: `output`, endpoint: `headphones-realtek-audio-9c22d4`, label: `Headphones (Realtek Audio)`, isDefault: false },
    { kind: `mic`, endpoint: `microphone-shure-mv7-31a0f5`, label: `Microphone (Shure MV7)`, isDefault: true },
    { kind: `mic`, endpoint: `microphone-array-realtek-audio-e8d613`, label: `Microphone Array (Realtek Audio)`, isDefault: false },
] as const;

// One line of speech every this long, its words revealed one by one while it is the guess.
const LINE_MS = 6_000;
const WORD_MS = 450;
const SCRIPT: readonly { readonly speaker: string; readonly text: string }[] = [
    { speaker: `S1`, text: `Okay, let's start with checkout. Where are we on the Stripe integration?` },
    { speaker: `S2`, text: `The pricing page has the button now, and test payments go through end to end.` },
    { speaker: `S1`, text: `Nice. Anything blocking the release on Thursday?` },
    { speaker: `S2`, text: `Only the webhook retries. If Stripe sends the same event twice we create two orders.` },
    { speaker: `S1`, text: `Let's make the handler idempotent on the event id before we ship.` },
    { speaker: `S2`, text: `Agreed. I'll add a unique index and a test that replays the event.` },
    { speaker: `S1`, text: `And the flaky signup test, is that still red on main?` },
    { speaker: `S2`, text: `An agent is on it. It looks like a race with the email queue.` },
    { speaker: `S1`, text: `Good. Let's check back on both tomorrow at the same time.` },
];

interface HeldSession {
    session: ListeningSession;
    // When its scripted speech began: the first line is final one LINE_MS later.
    readonly speechFrom: number;
}

const held: HeldSession[] = [];
const listeners = new Set<() => void>();
const changed = (): void => {
    for (const listener of listeners) {
        listener();
    }
};

const iso = (at: number): string => new Date(at).toISOString();
const isRunning = (entry: HeldSession): boolean => entry.session.state !== `stopped`;

/** The PC's card's two hearing switches, as its form left them. */
const hears = () => {
    const config = capabilityList().capabilities.find((capability) => capability.id === DEVICE)?.config ?? {};
    return { hearOutput: config[`hearOutput`] === `on`, hearMic: config[`hearMic`] === `on` };
};

const switchOff = (key: keyof typeof SWITCH_LABELS): string => `Turn on "${SWITCH_LABELS[key]}" on ${DEVICE}'s card to let this sandbox hear it.`;

const readersOf = (ref: string): number => held.filter((entry) => isRunning(entry) && entry.session.source === ref).length;

const sourcesNow = (): AudioSource[] => {
    const allowed = hears();
    const source = (id: string, kind: AudioSource[`kind`], label: string, key: keyof typeof SWITCH_LABELS, program?: (typeof PROGRAMS)[number]): AudioSource => {
        const ref = `${DEVICE}:${id}`;
        const granted = allowed[key];
        const readers = readersOf(ref);
        const listed: AudioSource = { ref, device: DEVICE, source: id, kind, label, available: granted, granted, live: readers > 0, readers };
        if (program !== undefined) {
            listed.pid = program.pid;
            listed.process = program.process;
        }
        if (granted) {
            listed.pulseSource = `${DEVICE}.${kind === `app` ? id.replace(`:`, `-`) : id.replace(`:`, `.`)}`;
        } else {
            listed.reason = switchOff(key);
        }
        return listed;
    };
    return [
        source(`output`, `output`, `Speakers (Realtek Audio)`, `hearOutput`),
        source(`mic`, `mic`, `Microphone (Shure MV7)`, `hearMic`),
        ...ENDPOINTS.map((one) => ({
            ...source(`${one.kind}:${one.endpoint}`, one.kind, one.label, one.kind === `mic` ? `hearMic` : `hearOutput`),
            endpoint: one.endpoint,
            isDefault: one.isDefault,
        })),
        ...PROGRAMS.map((program) => source(`app:${String(program.pid)}`, `app`, program.label, `hearOutput`, program)),
    ];
};

// The final segments a session has heard by `now` (by when it stopped, once it has), and the guess at the line after.
const finalsOf = (entry: HeldSession, now: number): TranscriptSegment[] => {
    const until = entry.session.stoppedAt === undefined ? now : Math.min(now, Date.parse(entry.session.stoppedAt));
    const count = Math.max(0, Math.floor((until - entry.speechFrom) / LINE_MS));
    return Array.from({ length: count }, (_, id) => segmentAt(entry, id, true, SCRIPT[id % SCRIPT.length]?.text ?? ``));
};

const segmentAt = (entry: HeldSession, id: number, final: boolean, text: string): TranscriptSegment => {
    const start = entry.speechFrom + id * LINE_MS;
    const line = SCRIPT[id % SCRIPT.length];
    const segment: TranscriptSegment = { type: `segment`, id, final, start: iso(start), end: iso(start + LINE_MS - 600), text };
    if (entry.session.diarize && line !== undefined) {
        segment.speaker = line.speaker;
    }
    return segment;
};

const partialOf = (entry: HeldSession, now: number): TranscriptSegment | undefined => {
    if (!isRunning(entry)) {
        return undefined;
    }
    const id = Math.max(0, Math.floor((now - entry.speechFrom) / LINE_MS));
    const words = (SCRIPT[id % SCRIPT.length]?.text ?? ``).split(` `);
    const shown = Math.floor((now - entry.speechFrom - id * LINE_MS) / WORD_MS);
    return shown <= 0 ? undefined : segmentAt(entry, id, false, words.slice(0, Math.min(shown, words.length)).join(` `));
};

const viewOf = (entry: HeldSession, now: number): ListeningSession => ({ ...entry.session, segments: finalsOf(entry, now).length });

const frameNow = (): AudioWatchFrame => {
    const now = Date.now();
    const live = [...new Set(held.filter(isRunning).map((entry) => entry.session.source))].map((ref) => ({
        ref,
        readers: readersOf(ref),
        since: held.findLast((entry) => isRunning(entry) && entry.session.source === ref)?.session.startedAt,
    }));
    return { sessions: held.map((entry) => viewOf(entry, now)), live };
};

const heldOf = (id: string): HeldSession => held.find((entry) => entry.session.id === id) ?? refuse(`No listening session is called "${id}".`, 404);

// A session the demo opens with names itself (`seed`); one a visitor starts gets a fresh id and the clock's now.
interface Seed {
    readonly id: string;
    readonly conversationId: string;
    readonly startedAt: number;
}

const sessionOf = (input: { readonly source: string; readonly language?: string | undefined; readonly diarize?: boolean | undefined }, seed?: Seed): HeldSession => {
    const id = seed?.id ?? `listen-${Math.random().toString(36).slice(2, 8)}`;
    const conversationId = seed?.conversationId;
    const startedAt = seed?.startedAt ?? Date.now();
    const label = sourcesNow().find((source) => source.ref === input.source)?.label ?? input.source;
    const session: ListeningSession = {
        id,
        source: input.source,
        label,
        state: `listening`,
        startedAt: iso(startedAt),
        engine: `parakeet`,
        diarize: input.diarize ?? false,
        transcriptPath: `${WORKSPACE_ROOT}/${STATE_DIR}/records/listening/${id}/transcript.jsonl`,
        segments: 0,
        endsAt: iso(startedAt + 240 * 60_000),
    };
    if (conversationId !== undefined) {
        session.conversationId = conversationId;
    }
    if (input.language !== undefined) {
        session.language = input.language;
    }
    return { speechFrom: startedAt, session };
};

// Everything opens on an agent twelve minutes into transcribing a call, keeping its sound; speech began 40 seconds
// before the page did, so its transcript has a few lines and grows from there. Its id is fixed, so the smoke's samples
// (scripts/samples/audio.samples.ts) can read and stop it.
if (!demoQuiet()) {
    const seeded = sessionOf({ source: `${DEVICE}:app:9312`, diarize: true }, { id: `listen-zoom-call`, conversationId: FEATURED_ID, startedAt: Date.now() - 12 * 60_000 });
    held.push({
        speechFrom: Date.now() - 40_000,
        session: { ...seeded.session, recordingPath: seeded.session.transcriptPath.replace(`transcript.jsonl`, `sound.ogg`) },
    });
}

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener(
            `abort`,
            () => {
                clearTimeout(timer);
                resolve();
            },
            { once: true },
        );
    });

const transcript = async (input: SandboxHandlerInput<`audio`, `transcript`>, signal: AbortSignal): Promise<TranscriptRead> => {
    const entry = heldOf(input.id);
    const after = (now: number): TranscriptSegment[] => finalsOf(entry, now).filter((segment) => input.after === undefined || segment.id > input.after);
    if (after(Date.now()).length === 0 && isRunning(entry) && (input.wait ?? 0) > 0) {
        // The next word of the guess when it was asked for, else the next line: what would wake the daemon's own wait.
        const sinceSpeech = Date.now() - entry.speechFrom;
        await pause(Math.min((input.wait ?? 0) * 1000, input.partial === true ? WORD_MS : LINE_MS - (sinceSpeech % LINE_MS) + 50), signal);
    }
    const now = Date.now();
    const read: TranscriptRead = { session: viewOf(entry, now), segments: after(now), more: false };
    const partial = input.partial === true ? partialOf(entry, now) : undefined;
    if (partial !== undefined) {
        read.partial = partial;
    }
    return read;
};

export const audioDoors = {
    sources: () => ({ sources: sourcesNow() }),
    sessions: () => ({ sessions: frameNow().sessions }),
    start: (input) => {
        const source = sourcesNow().find((candidate) => candidate.ref === input.source) ?? refuse(`No source is called "${input.source}".`, 404);
        if (!source.granted) {
            refuse(source.reason ?? `This source cannot be heard.`, 403);
        }
        const sharing = held.find((entry) => isRunning(entry) && entry.session.source === input.source);
        if (sharing !== undefined) {
            refuse(`\`${sharing.session.id}\` already transcribes ${input.source}: read its transcript instead, or stop it first.`, 409);
        }
        const entry = sessionOf(input);
        held.unshift(entry);
        changed();
        return viewOf(entry, Date.now());
    },
    stop: ({ id }) => {
        const entry = heldOf(id);
        if (isRunning(entry)) {
            entry.session = { ...entry.session, state: `stopped`, stoppedAt: iso(Date.now()), stopReason: `asked` };
            changed();
        }
        return viewOf(entry, Date.now());
    },
    transcript: (input, call) => transcript(input, call.signal),
    watch: () =>
        new Frames<AudioWatchFrame>((sink) => {
            const send = (): void => sink.emit(frameNow());
            send();
            listeners.add(send);
            return () => {
                listeners.delete(send);
            };
        }),
} satisfies Doors<`audio`>;
