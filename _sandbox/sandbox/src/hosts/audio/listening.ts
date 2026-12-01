import { randomBytes } from "node:crypto";
import {
    type AudioSettings,
    type ListeningSession,
    type ListeningStopReason,
    type ListenStartInput,
    parseAudioSourceRef,
    type TranscriptEvent,
    type TranscriptSegment,
} from "@intentic/sandbox-contract/schemas/audio";
import type { AudioLive, TranscriptRead, TranscriptReadInput } from "@intentic/sandbox-contract/schemas/audio-sessions";
import type { AuditActor, AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { DeviceAudioSourceKindSchema } from "@intentic/sandbox-contract/schemas/device-audio";
import { speechEngineFor } from "@intentic/sandbox-contract/schemas/speech";
import type { Listener, ListenerOptions } from "@intentic/speech/listen";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import { type AudioBroker, type AudioReader, AudioRefused } from "./audio-broker.js";
import { cardLabel } from "./audio-listing.js";
import { listenerHooks, pumpSource, recordSource, type RunHooks, runningSession } from "./listening-run.js";
import type { ListeningFiles } from "./listening-store.js";
import { phraseMatcher, WAKE_CONTEXT, WAKE_EVERY_MS, type WakeAsk, wakePrompt } from "./listening-wake.js";

/* LISTENING SESSIONS (2026-12-01): a computer's sound, transcribed into a file an agent reads (schemas/audio.ts). A
   session opens the source through the broker at 16 kHz mono (which shows "listening" on that computer for as long as
   anything here reads it), feeds the speech listener (listening-run.ts) and appends what it hears to its transcript
   (listening-store.ts): finals only, the running guesses kept in memory for a reader that asks. It stops when asked, at
   its time limit, when the source's switch goes off, when the stream cannot be had back, or when transcription fails
   for good; nothing resumes one across a daemon restart, so `recover` marks one left running as stopped at boot.

   Each start and stop is in the audit log (`audio.listen.*`: who, the source, how long, whether it recorded). Never what
   was said. A session started by a conversation with `wakeOn` continues that conversation when the phrase is heard
   (listening-wake.ts), at most once in WAKE_EVERY_MS. */

// Transcribing is CPU-bound: a few at once, and one per source (a second would transcribe the same sound again).
const MAX_RUNNING = 4;
// The most final segments one read answers; the rest are `more`.
const READ_MAX = 200;
// The most sessions the listing answers, newest first.
const LIST_MAX = 200;
// How long a stop waits for speech still being heard to reach the transcript.
const FLUSH_MS = 20_000;

// Who starts a session: the conversation whose agent asked (which `wakeOn` continues), and who that is in the audit log.
export interface ListenBy {
    readonly conversationId?: string;
    readonly actor: AuditActor;
}

export interface ListeningDeps {
    readonly broker: Pick<AudioBroker, "open" | "streams" | "subscribe">;
    readonly listener: (options: ListenerOptions) => Listener;
    readonly settings: () => Promise<AudioSettings>;
    readonly files: ListeningFiles;
    readonly audit: (event: AuditEvent) => void;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now?: () => number;
    // Runs `run` after `ms`, answering its cancel.
    readonly timer?: (ms: number, run: () => void) => () => void;
    readonly flushMs?: number;
}

export interface ListeningSessions {
    // Throws AudioRefused for a source that cannot be heard, or one too many sessions.
    readonly start: (input: ListenStartInput, by: ListenBy) => Promise<ListeningSession>;
    // The session as it ended, or as it already was; undefined for no such session.
    readonly stop: (id: string, reason: ListeningStopReason, by?: AuditActor, message?: string) => Promise<ListeningSession | undefined>;
    readonly list: () => Promise<ListeningSession[]>;
    readonly get: (id: string) => Promise<ListeningSession | undefined>;
    readonly read: (id: string, ask: Omit<TranscriptReadInput, "id">, signal?: AbortSignal) => Promise<TranscriptRead | undefined>;
    // The sources a computer is being heard on now, by anything here.
    readonly live: () => AudioLive[];
    // Told whenever a session starts, changes state or stops, and whenever a device stream opens or closes.
    readonly subscribe: (listener: () => void) => () => void;
    // At boot: every session a previous daemon left running, stopped with reason `error`; answers their ids.
    readonly recover: () => Promise<string[]>;
    // The retention sweep: stopped sessions' transcripts (whole folders) or recordings from before `before`.
    readonly expire: (what: "transcripts" | "recordings", before: number) => Promise<string[]>;
    // How a heard `wakeOn` continues a conversation (listening-wake.ts wakeConversation), answering what became of it;
    // set at boot by a layer that may read conversations, which this one may not.
    readonly useWake: (wake: Wake) => void;
}

export type Wake = (ask: WakeAsk) => Promise<string>;

type Change = "final" | "partial" | "state";

interface Running {
    session: ListeningSession;
    readonly reader: AudioReader;
    readonly recorder: AudioReader | undefined;
    recording: Promise<void>;
    listener: Listener | undefined;
    readonly cancelTimer: () => void;
    readonly keepRecordingsDays: number;
    readonly heard: ((text: string) => boolean) | undefined;
    readonly recent: TranscriptSegment[];
    lastWakeAt: number | undefined;
    partial: TranscriptSegment | undefined;
    readonly waiters: Set<(change: Change) => void>;
    stopping: Promise<ListeningSession> | undefined;
}

interface State {
    readonly deps: ListeningDeps;
    readonly now: () => number;
    readonly timer: (ms: number, run: () => void) => () => void;
    readonly running: Map<string, Running>;
    wake: Wake | undefined;
    // Sources a start is opening now, held against a second start of the same one meanwhile.
    readonly opening: Set<string>;
    readonly listeners: Set<() => void>;
}

const SYSTEM: AuditActor = { kind: "system", reason: "listening session" };

const realTimer = (ms: number, run: () => void): (() => void) => {
    const handle = setTimeout(run, ms);
    handle.unref();
    return () => clearTimeout(handle);
};

const iso = (ms: number): string => new Date(ms).toISOString();

const notify = (state: State): void => {
    for (const listener of state.listeners) {
        listener();
    }
};

const changed = (running: Running, change: Change): void => {
    for (const waiter of running.waiters) {
        waiter(change);
    }
};

const sessionIdOf = (now: number): string => `listen-${now.toString(36)}-${randomBytes(2).toString("hex")}`;

// What a source is called until its computer says: the card's words, or the program's id.
const labelOf = (ref: string): string => {
    const parsed = parseAudioSourceRef(ref);
    if (parsed === undefined) {
        return ref;
    }
    const kind = DeviceAudioSourceKindSchema.parse(parsed.source.split(":")[0]);
    return kind === "app" ? `${parsed.device}'s program ${parsed.source.slice(4)}` : cardLabel(parsed.device, kind);
};

// Writes that must not stop the session: a failed one is logged, and the session goes on.
const persist = (state: State, id: string, work: Promise<unknown>): Promise<void> =>
    work.then(
        () => undefined,
        (error: Error) => state.deps.logger.warn({ err: error, session: id }, "listening: a transcript write failed"),
    );

const append = (state: State, running: Running, event: TranscriptEvent): Promise<void> => persist(state, running.session.id, state.deps.files.append(running.session.id, event));

const refuseStart = (state: State, source: string): void => {
    const sharing = [...state.running.values()].find((running) => running.session.source === source);
    if (sharing !== undefined) {
        throw new AudioRefused(
            409,
            `\`${sharing.session.id}\` already transcribes ${source}: read its transcript instead, or stop it first.`,
        );
    }
    if (state.opening.has(source)) {
        throw new AudioRefused(409, `A session on ${source} is starting already: read its transcript once it has, or stop it first.`);
    }
    if (state.running.size + state.opening.size >= MAX_RUNNING) {
        throw new AudioRefused(409, `${String(MAX_RUNNING)} listening sessions are running already, the most at once: stop one first.`);
    }
};

// The session's readers: its sound for the listener, and the device's packets for a recording.
const openReaders = async (state: State, input: ListenStartInput, by: ListenBy): Promise<{ reader: AudioReader; recorder: AudioReader | undefined }> => {
    const readerBy = { ...opt("conversationId", by.conversationId), label: "a listening session" };
    const reader = await state.deps.broker.open(input.source, { rate: 16_000, channels: 1, silence: "skip", queueMs: 10_000, by: readerBy });
    if (input.record !== true) {
        return { reader, recorder: undefined };
    }
    try {
        return { reader, recorder: await state.deps.broker.open(input.source, { mode: "opus", channels: 1, queueMs: 10_000, by: readerBy }) };
    } catch (error) {
        reader.close();
        throw error;
    }
};

const sessionOf = (state: State, input: ListenStartInput, by: ListenBy, settings: AudioSettings): ListeningSession => {
    const now = state.now();
    const id = sessionIdOf(now);
    const language = input.language ?? settings.language;
    const minutes = Math.min(input.maxMinutes ?? settings.maxListenMinutes, settings.maxListenMinutes);
    return {
        id,
        source: input.source,
        label: labelOf(input.source),
        state: "starting",
        startedAt: iso(now),
        ...opt("conversationId", by.conversationId),
        ...opt("language", language),
        engine: settings.engine === "auto" ? speechEngineFor(language) : settings.engine,
        diarize: input.diarize ?? settings.diarize,
        ...opt("wakeOn", input.wakeOn),
        transcriptPath: state.deps.files.transcriptPath(id),
        ...opt("recordingPath", input.record === true ? state.deps.files.recordingPath(id) : undefined),
        segments: 0,
        endsAt: iso(now + minutes * 60_000),
    };
};

// The phrase was heard: the starting conversation is continued, unless it was in the last WAKE_EVERY_MS.
const maybeWake = (state: State, running: Running, segment: TranscriptSegment): void => {
    const { session } = running;
    const now = state.now();
    if (running.heard?.(segment.text) !== true || session.conversationId === undefined || session.wakeOn === undefined) {
        return;
    }
    if (running.lastWakeAt !== undefined && now - running.lastWakeAt < WAKE_EVERY_MS) {
        return;
    }
    running.lastWakeAt = now;
    const ask: WakeAsk = {
        conversationId: session.conversationId,
        prompt: wakePrompt({ sessionId: session.id, source: session.source, label: session.label, phrase: session.wakeOn, segments: running.recent }),
        outside: `audio:${session.source}`,
        messageId: `${session.id}-wake-${String(segment.id)}`,
    };
    const wake: Wake = state.wake ?? (async () => "nobody was woken: the sandbox is still starting.");
    void wake(ask).then(
        (outcome) => append(state, running, { type: "note", at: iso(state.now()), text: `Heard "${session.wakeOn ?? ""}": ${outcome}` }),
        (error: Error) => state.deps.logger.warn({ err: error, session: session.id }, "listening: the wake could not be delivered"),
    );
};

const onFinal = (state: State, running: Running, segment: TranscriptSegment): void => {
    if (running.partial?.id === segment.id) {
        running.partial = undefined;
    }
    running.recent.push(segment);
    running.recent.splice(0, Math.max(0, running.recent.length - WAKE_CONTEXT));
    // Counted, and readers woken, once the line is in the file they read.
    void append(state, running, segment).then(() => {
        running.session = runningSession(running.session, { segments: running.session.segments + 1 });
        changed(running, "final");
    });
    maybeWake(state, running, segment);
};

const hooksOf = (state: State, running: Running): RunHooks => ({
    append: (event) => void append(state, running, event),
    final: (segment) => onFinal(state, running, segment),
    partial: (segment) => {
        running.partial = segment;
        changed(running, "partial");
    },
    state: (now, label) => {
        if (running.stopping !== undefined) {
            return;
        }
        running.session = runningSession(running.session, { state: now, ...opt("label", label) });
        void persist(state, running.session.id, state.deps.files.writeSession(running.session));
        changed(running, "state");
        notify(state);
    },
    end: (reason, message) => void stop(state, running.session.id, reason, SYSTEM, message),
});

const auditStart = (state: State, session: ListeningSession, by: ListenBy): void =>
    state.deps.audit({
        actor: by.actor,
        action: "audio.listen.start",
        target: session.source,
        details: {
            session: session.id,
            source: session.source,
            recorded: session.recordingPath !== undefined,
            endsAt: session.endsAt,
            ...opt("conversationId", session.conversationId),
            wakeOn: session.wakeOn !== undefined,
        },
    });

const auditStop = (state: State, session: ListeningSession, actor: AuditActor, recorded: boolean): void =>
    state.deps.audit({
        actor,
        action: "audio.listen.stop",
        target: session.source,
        details: {
            session: session.id,
            source: session.source,
            reason: session.stopReason ?? "error",
            seconds: Math.round((Date.parse(session.stoppedAt ?? session.startedAt) - Date.parse(session.startedAt)) / 1000),
            recorded,
            segments: session.segments,
        },
    });

const start = async (state: State, input: ListenStartInput, by: ListenBy): Promise<ListeningSession> => {
    refuseStart(state, input.source);
    state.opening.add(input.source);
    try {
        return await begin(state, input, by);
    } finally {
        state.opening.delete(input.source);
    }
};

const begin = async (state: State, input: ListenStartInput, by: ListenBy): Promise<ListeningSession> => {
    const settings = await state.deps.settings();
    const readers = await openReaders(state, input, by);
    const session = sessionOf(state, input, by, settings);
    try {
        await state.deps.files.writeSession(session);
        await state.deps.files.append(session.id, { type: "started", at: session.startedAt, source: session.source, label: session.label });
    } catch (error) {
        readers.reader.close();
        readers.recorder?.close();
        throw error;
    }
    const running: Running = {
        session,
        ...readers,
        recording: Promise.resolve(),
        listener: undefined,
        cancelTimer: state.timer(Date.parse(session.endsAt) - state.now(), () => void stop(state, session.id, "time-limit", SYSTEM)),
        keepRecordingsDays: settings.keepRecordingsDays,
        heard: input.wakeOn === undefined ? undefined : phraseMatcher(input.wakeOn),
        recent: [],
        lastWakeAt: undefined,
        partial: undefined,
        waiters: new Set(),
        stopping: undefined,
    };
    state.running.set(session.id, running);
    const hooks = hooksOf(state, running);
    const listener = state.deps.listener({ engine: session.engine ?? speechEngineFor(session.language), ...opt("language", session.language), diarize: session.diarize, ...listenerHooks(hooks) });
    running.listener = listener;
    if (readers.recorder !== undefined && session.recordingPath !== undefined) {
        running.recording = persist(state, session.id, recordSource(readers.recorder, session.recordingPath, `source=${session.source}`));
    }
    void pumpSource(readers.reader, listener, hooks).catch((error: Error) => void stop(state, session.id, "error", SYSTEM, error.message));
    auditStart(state, session, by);
    notify(state);
    return session;
};

// Resolves after `ms` at the latest.
const bounded = (state: State, work: Promise<void>, ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
        const cancel = state.timer(ms, resolve);
        void work.finally(() => {
            cancel();
            resolve();
        });
    });

// The recording a session kept, removed where the owner keeps none past its stop.
const settleRecording = async (state: State, running: Running): Promise<string | undefined> => {
    const path = running.session.recordingPath;
    if (path === undefined || running.keepRecordingsDays > 0) {
        return path;
    }
    await persist(state, running.session.id, state.deps.files.removeRecording(running.session.id));
    await append(state, running, { type: "note", at: iso(state.now()), text: "The recording was removed as the session stopped (audio.keepRecordingsDays is 0)." });
    return undefined;
};

const finish = async (state: State, running: Running, reason: ListeningStopReason, actor: AuditActor, message: string | undefined): Promise<ListeningSession> => {
    const { id } = running.session;
    running.cancelTimer();
    running.reader.close();
    running.recorder?.close();
    if (running.listener !== undefined) {
        await bounded(state, running.listener.flush(), state.deps.flushMs ?? FLUSH_MS);
        running.listener.close();
    }
    await running.recording;
    const recorded = running.session.recordingPath !== undefined;
    const recordingPath = await settleRecording(state, running);
    const at = iso(state.now());
    await append(state, running, { type: "stopped", at, reason, ...opt("message", message) });
    const { recordingPath: _kept, ...rest } = running.session;
    const session: ListeningSession = { ...rest, state: "stopped", stoppedAt: at, stopReason: reason, ...opt("recordingPath", recordingPath) };
    await persist(state, id, state.deps.files.writeSession(session));
    running.session = session;
    state.running.delete(id);
    auditStop(state, session, actor, recorded);
    changed(running, "state");
    notify(state);
    return session;
};

const stop = (state: State, id: string, reason: ListeningStopReason, actor: AuditActor = SYSTEM, message?: string): Promise<ListeningSession | undefined> => {
    const running = state.running.get(id);
    if (running === undefined) {
        return state.deps.files.readSession(id);
    }
    running.stopping ??= finish(state, running, reason, actor, message);
    return running.stopping;
};

const get = async (state: State, id: string): Promise<ListeningSession | undefined> => state.running.get(id)?.session ?? (await state.deps.files.readSession(id));

const list = async (state: State): Promise<ListeningSession[]> => {
    const stored = (await state.deps.files.sessions()).filter((session) => !state.running.has(session.id));
    const all = [...[...state.running.values()].map((running) => running.session), ...stored];
    return all.toSorted((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, LIST_MAX);
};

const finalsAfter = (events: readonly TranscriptEvent[], after: number | undefined): TranscriptSegment[] => {
    const finals = events.filter((event): event is TranscriptSegment => event.type === "segment" && event.final);
    if (after === undefined) {
        return finals;
    }
    // In file order from the one named: a segment's id is given when it is first told, so order is the file's.
    const at = finals.findIndex((segment) => segment.id === after);
    return at === -1 ? finals.filter((segment) => segment.id > after) : finals.slice(at + 1);
};

// Resolves on the session's next change a reader asked to be woken by, the deadline, or the caller giving up.
const nextChange = (state: State, running: Running, partial: boolean, ms: number, signal: AbortSignal | undefined): Promise<void> =>
    new Promise<void>((resolve) => {
        const done = (): void => {
            running.waiters.delete(waiter);
            cancel();
            signal?.removeEventListener("abort", done);
            resolve();
        };
        const waiter = (change: Change): void => {
            if (change !== "partial" || partial) {
                done();
            }
        };
        running.waiters.add(waiter);
        const cancel = state.timer(ms, done);
        signal?.addEventListener("abort", done, { once: true });
    });

const answer = async (state: State, session: ListeningSession, ask: Omit<TranscriptReadInput, "id">): Promise<TranscriptRead> => {
    const all = finalsAfter(await state.deps.files.events(session.id), ask.after);
    const partial = ask.partial === true ? state.running.get(session.id)?.partial : undefined;
    return { session, segments: all.slice(0, READ_MAX), ...opt("partial", partial), more: all.length > READ_MAX };
};

const read = async (state: State, id: string, ask: Omit<TranscriptReadInput, "id">, signal: AbortSignal | undefined): Promise<TranscriptRead | undefined> => {
    const session = await get(state, id);
    if (session === undefined) {
        return undefined;
    }
    const running = state.running.get(id);
    // What was counted before the file was read: a segment that lands while it is read is answered, not waited past.
    const counted = running?.session.segments;
    const first = await answer(state, session, ask);
    const waitMs = (ask.wait ?? 0) * 1000;
    if (first.segments.length > 0 || running === undefined || waitMs <= 0 || signal?.aborted === true) {
        return first;
    }
    if (running.session.segments === counted && state.running.has(id)) {
        await nextChange(state, running, ask.partial === true, waitMs, signal);
    }
    return answer(state, running.session, ask);
};

const LEFT_RUNNING = "The sandbox restarted while this session was listening, and a session is not resumed across a restart: start a new one to listen on.";

// One session a previous daemon left running, stopped as of now.
const recoverOne = async (state: State, session: ListeningSession, keepRecordingsDays: number): Promise<void> => {
    const { files } = state.deps;
    const at = iso(state.now());
    const segments = (await files.events(session.id)).filter((event) => event.type === "segment" && event.final).length;
    const dropRecording = session.recordingPath !== undefined && keepRecordingsDays === 0;
    if (dropRecording) {
        await files.removeRecording(session.id);
    }
    await files.append(session.id, { type: "stopped", at, reason: "error", message: LEFT_RUNNING });
    const { recordingPath, ...rest } = session;
    const stopped: ListeningSession = { ...rest, state: "stopped", stoppedAt: at, stopReason: "error", segments, ...opt("recordingPath", dropRecording ? undefined : recordingPath) };
    await files.writeSession(stopped);
    auditStop(state, stopped, { kind: "system", reason: "daemon restart" }, recordingPath !== undefined);
};

const recover = async (state: State): Promise<string[]> => {
    const left = (await state.deps.files.sessions()).filter((session) => session.state !== "stopped" && !state.running.has(session.id));
    if (left.length === 0) {
        return [];
    }
    const { keepRecordingsDays } = await state.deps.settings();
    const recovered: string[] = [];
    for (const session of left) {
        try {
            await recoverOne(state, session, keepRecordingsDays);
            recovered.push(session.id);
        } catch (error) {
            state.deps.logger.warn({ err: error, session: session.id }, "listening: a session left running could not be marked stopped");
        }
    }
    notify(state);
    return recovered;
};

const expire = async (state: State, what: "transcripts" | "recordings", before: number): Promise<string[]> => {
    const { files } = state.deps;
    const old = (await files.sessions()).filter(
        (session) => session.state === "stopped" && Date.parse(session.stoppedAt ?? session.startedAt) < before && (what === "transcripts" || session.recordingPath !== undefined),
    );
    for (const session of old) {
        if (what === "transcripts") {
            await files.removeSession(session.id);
            continue;
        }
        await files.removeRecording(session.id);
        const { recordingPath: _gone, ...rest } = session;
        await files.writeSession(rest);
        await files.append(session.id, { type: "note", at: iso(state.now()), text: "The recording was removed by the audio.keepRecordingsDays setting." });
    }
    if (old.length > 0) {
        notify(state);
    }
    return old.map((session) => session.id);
};

export const createListeningSessions = (deps: ListeningDeps): ListeningSessions => {
    const state: State = { deps, now: deps.now ?? Date.now, timer: deps.timer ?? realTimer, running: new Map(), wake: undefined, opening: new Set(), listeners: new Set() };
    return {
        start: (input, by) => start(state, input, by),
        stop: (id, reason, by, message) => stop(state, id, reason, by, message),
        list: () => list(state),
        get: (id) => get(state, id),
        read: (id, ask, signal) => read(state, id, ask, signal),
        live: () =>
            deps.broker
                .streams()
                .filter((stream) => stream.live)
                .map((stream) => ({ ref: stream.ref, readers: stream.readers, ...opt("since", stream.since === undefined ? undefined : iso(stream.since)) })),
        subscribe: (listener) => {
            state.listeners.add(listener);
            const unsubscribe = deps.broker.subscribe(() => listener());
            return () => {
                state.listeners.delete(listener);
                unsubscribe();
            };
        },
        recover: () => recover(state),
        expire: (what, before) => expire(state, what, before),
        useWake: (wake) => {
            state.wake = wake;
        },
    };
};
