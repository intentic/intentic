import { randomBytes } from "node:crypto";
import {
    type CameraSettings,
    parseCameraRef,
    type WatchEvent,
    type WatchingSession,
    type WatchingStopReason,
    type WatchStartInput,
} from "@intentic/sandbox-contract/schemas/camera";
import { type CameraLive, WATCH_EVENTS_MAX, type WatchEventsInput, type WatchEventsRead } from "@intentic/sandbox-contract/schemas/camera-sessions";
import type { AuditActor, AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import { type CameraBroker, type CameraReader, CameraRefused } from "./camera-broker.js";
import { cardLabel } from "./camera-listing.js";
import type { CameraEndReason, CameraFrameItem, CameraItem } from "./camera-reader.js";
import type { FrameCompare, FrameSignature } from "./watching-change.js";
import { frameFileOf, type WatchingFiles } from "./watching-store.js";
import { WAKE_EVERY_MS, type WakeAsk, wakePrompt } from "./watching-wake.js";

/* WATCHING SESSIONS (2026-12-02): a computer's camera, kept as frames an agent looks at later (schemas/camera.ts), the
   camera's counterpart of a listening session (hosts/audio/listening.ts). A session opens the camera through the broker
   (which shows "watching" on that computer, and lights the camera, for as long as anything here reads it), keeps one
   frame every `everySeconds` and, with `onChange`, every frame that changed past it since the last one kept
   (watching-change.ts), and appends each to its events (watching-store.ts). It stops when asked, at its time limit,
   when the switch goes off, or when the stream cannot be had back; nothing resumes one across a daemon restart, so
   `recover` marks one left running as stopped at boot.

   Each start and stop is in the audit log (`camera.watch.*`: who, the camera, how long, how many frames). Never a
   frame. A session started by a conversation with `wakeOnChange` continues that conversation when a change is kept
   (watching-wake.ts), at most once in WAKE_EVERY_MS. */

// Each session holds a device stream open and compares its frames: a handful at once.
const MAX_RUNNING = 6;
// The most sessions the listing answers, newest first.
const LIST_MAX = 200;
// One frame every this long when a session asked for neither an interval nor changes.
const DEFAULT_EVERY_MS = 10_000;
// The rate a session asks of the camera: enough to see a change within a fifth of a second, never more than it keeps.
const CHANGE_FPS = 5;
// How long a stop waits for a frame being written to land.
const SETTLE_MS = 5_000;
// How many events one read answers when it named no limit.
const EVENTS_DEFAULT = 200;

// Who starts a session: the conversation whose agent asked (which `wakeOnChange` continues), and who that is in the audit log.
export interface WatchBy {
    readonly conversationId?: string;
    readonly actor: AuditActor;
}

export type Wake = (ask: WakeAsk) => Promise<string>;

export interface WatchingDeps {
    readonly broker: Pick<CameraBroker, "open" | "streams" | "subscribe">;
    readonly compare: FrameCompare;
    readonly settings: () => Promise<CameraSettings>;
    readonly files: WatchingFiles;
    readonly audit: (event: AuditEvent) => void;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now?: () => number;
    // Runs `run` after `ms`, answering its cancel.
    readonly timer?: (ms: number, run: () => void) => () => void;
}

export interface WatchingSessions {
    // Throws CameraRefused for a camera that cannot be seen, or one too many sessions.
    readonly start: (input: WatchStartInput, by: WatchBy) => Promise<WatchingSession>;
    // The session as it ended, or as it already was; undefined for no such session.
    readonly stop: (id: string, reason: WatchingStopReason, by?: AuditActor, message?: string) => Promise<WatchingSession | undefined>;
    readonly list: () => Promise<WatchingSession[]>;
    readonly get: (id: string) => Promise<WatchingSession | undefined>;
    readonly events: (id: string, ask: Omit<WatchEventsInput, "id">) => Promise<WatchEventsRead | undefined>;
    // The cameras a computer is being watched through now, by anything here.
    readonly live: () => CameraLive[];
    // Told whenever a session starts, keeps a frame, changes state or stops, and whenever a device stream opens or closes.
    readonly subscribe: (listener: () => void) => () => void;
    // At boot: every session a previous daemon left running, stopped with reason `error`; answers their ids.
    readonly recover: () => Promise<string[]>;
    // The retention sweep: stopped sessions' folders from before `before`; answers their ids.
    readonly expire: (before: number) => Promise<string[]>;
    // How a kept change continues a conversation (watching-wake.ts wakeConversation), answering what became of it; set
    // at boot by a layer that may read conversations, which this one may not.
    readonly useWake: (wake: Wake) => void;
}

interface Running {
    session: WatchingSession;
    readonly reader: CameraReader;
    readonly cancelTimer: () => void;
    readonly keepFramesDays: number;
    readonly everyMs: number | undefined;
    readonly onChange: number | undefined;
    // The capture time of the last frame kept for the interval, and the thumbnail of the last frame kept at all.
    lastIntervalAt: number | undefined;
    reference: FrameSignature | undefined;
    lastWakeAt: number | undefined;
    pausedAt: number | undefined;
    reconnecting: boolean;
    started: boolean;
    pumping: Promise<void>;
    stopping: Promise<WatchingSession> | undefined;
}

interface State {
    readonly deps: WatchingDeps;
    readonly now: () => number;
    readonly timer: (ms: number, run: () => void) => () => void;
    readonly running: Map<string, Running>;
    readonly listeners: Set<() => void>;
    wake: Wake | undefined;
    // Starts opening their camera now, counted against MAX_RUNNING meanwhile.
    opening: number;
}

const SYSTEM: AuditActor = { kind: "system", reason: "watching session" };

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

const sessionIdOf = (now: number): string => `watch-${now.toString(36)}-${randomBytes(2).toString("hex")}`;

// What a camera is called until its computer says.
const labelOf = (ref: string): string => {
    const parsed = parseCameraRef(ref);
    return parsed === undefined ? ref : parsed.camera === "default" ? cardLabel(parsed.device) : `${parsed.device}'s camera ${parsed.camera}`;
};

// Writes that must not stop the session: a failed one is logged, and the session goes on.
const persist = (state: State, id: string, work: Promise<unknown>): Promise<void> =>
    work.then(
        () => undefined,
        (error: Error) => state.deps.logger.warn({ err: error, session: id }, "watching: a write failed"),
    );

const append = (state: State, running: Running, event: WatchEvent): Promise<void> => persist(state, running.session.id, state.deps.files.append(running.session.id, event));

const update = (state: State, running: Running, changes: Partial<WatchingSession>): void => {
    if (running.stopping !== undefined) {
        return;
    }
    running.session = { ...running.session, ...changes };
    void persist(state, running.session.id, state.deps.files.writeSession(running.session));
    notify(state);
};

// The rate a session asks of the camera: its interval's, or enough to see changes; never above CHANGE_FPS.
const fpsOf = (everyMs: number | undefined, onChange: number | undefined): number =>
    onChange !== undefined ? CHANGE_FPS : Math.min(CHANGE_FPS, Math.max(1, Math.ceil(1000 / (everyMs ?? DEFAULT_EVERY_MS))));

const sessionOf = (state: State, input: WatchStartInput, by: WatchBy, settings: CameraSettings): WatchingSession => {
    const now = state.now();
    const id = sessionIdOf(now);
    const minutes = Math.min(input.maxMinutes ?? settings.maxWatchMinutes, settings.maxWatchMinutes);
    const everySeconds = input.everySeconds ?? (input.onChange === undefined ? DEFAULT_EVERY_MS / 1000 : undefined);
    return {
        id,
        camera: input.camera,
        label: labelOf(input.camera),
        state: "starting",
        startedAt: iso(now),
        ...opt("conversationId", by.conversationId),
        ...opt("everySeconds", everySeconds),
        ...opt("onChange", input.onChange),
        wakeOnChange: input.wakeOnChange === true,
        framesDir: state.deps.files.framesDir(id),
        eventsPath: state.deps.files.eventsPath(id),
        frames: 0,
        changes: 0,
        endsAt: iso(now + minutes * 60_000),
    };
};

// A change was kept: the starting conversation is continued, unless it was in the last WAKE_EVERY_MS.
const maybeWake = (state: State, running: Running, frame: { readonly path: string; readonly at: string; readonly change: number }): void => {
    const { session } = running;
    const now = state.now();
    if (!session.wakeOnChange || session.conversationId === undefined) {
        return;
    }
    if (running.lastWakeAt !== undefined && now - running.lastWakeAt < WAKE_EVERY_MS) {
        return;
    }
    running.lastWakeAt = now;
    const ask: WakeAsk = {
        conversationId: session.conversationId,
        prompt: wakePrompt({ sessionId: session.id, camera: session.camera, label: session.label, framePath: frame.path, at: frame.at, change: frame.change }),
        outside: `camera:${session.camera}`,
        messageId: `${session.id}-wake-${frame.at}`,
    };
    const wake: Wake = state.wake ?? (async () => "nobody was woken: the sandbox is still starting.");
    void wake(ask).then(
        (outcome) => append(state, running, { type: "note", at: iso(state.now()), text: `The scene changed: ${outcome}` }),
        (error: Error) => state.deps.logger.warn({ err: error, session: session.id }, "watching: the wake could not be delivered"),
    );
};

// Why a frame is kept, and its change: the interval come round, a change past the threshold, or neither.
const verdictOf = async (state: State, running: Running, frame: CameraFrameItem) => {
    const due = running.everyMs !== undefined && (running.lastIntervalAt === undefined || frame.wallMs - running.lastIntervalAt >= running.everyMs);
    const signature = running.onChange === undefined ? undefined : await state.deps.compare.signature(frame.jpeg);
    const change = signature === undefined || running.reference === undefined ? undefined : state.deps.compare.change(running.reference, signature);
    // The first frame a change-only session decodes is its baseline: compared against, never kept.
    if (signature !== undefined && running.reference === undefined && running.everyMs === undefined) {
        running.reference = signature;
    }
    const changed = change !== undefined && running.onChange !== undefined && change >= running.onChange;
    return { due, changed, change, signature };
};

const keep = async (state: State, running: Running, frame: CameraFrameItem): Promise<void> => {
    const { due, changed, change, signature } = await verdictOf(state, running, frame);
    if (!due && !changed) {
        return;
    }
    const { id } = running.session;
    const file = frameFileOf(frame.wallMs);
    const at = iso(frame.wallMs);
    let path: string;
    try {
        path = await state.deps.files.writeFrame(id, file, frame.jpeg);
    } catch (error) {
        state.deps.logger.warn({ err: error, session: id }, "watching: a frame could not be written");
        return;
    }
    if (due) {
        running.lastIntervalAt = frame.wallMs;
    }
    running.reference = signature ?? running.reference;
    await append(state, running, { type: "frame", at, file, why: changed ? "change" : "interval", ...opt("change", change === undefined ? undefined : Math.min(1, change)) });
    update(state, running, { frames: running.session.frames + 1, changes: running.session.changes + (changed ? 1 : 0) });
    if (changed) {
        maybeWake(state, running, { path, at, change: change ?? 0 });
    }
};

// Why the reader ended, as the session's stop reason; undefined for a close the session made itself.
const STOP_OF_END = {
    closed: undefined,
    revoked: "revoked",
    refused: "revoked",
    lost: "lost",
    error: "error",
} as const satisfies Record<CameraEndReason, WatchingStopReason | undefined>;

// Back from a drop: the session is watching again.
const seenAgain = (state: State, running: Running): void => {
    if (running.reconnecting) {
        running.reconnecting = false;
        update(state, running, { state: "watching" });
    }
};

// One reader item, into the session's frames and events; answers false once the reader ended.
const take = async (state: State, running: Running, item: CameraItem): Promise<boolean> => {
    switch (item.type) {
        case "start":
            if (!running.started) {
                running.started = true;
                await append(state, running, { type: "started", at: iso(state.now()), camera: running.session.camera, label: item.label, width: item.width, height: item.height });
            }
            update(state, running, { state: "watching", label: item.label });
            return true;
        case "frame":
            seenAgain(state, running);
            await keep(state, running, item);
            return true;
        case "gap":
            seenAgain(state, running);
            await append(state, running, { type: "gap", start: iso(item.fromMs), end: iso(item.toMs), reason: "reconnecting" });
            return true;
        case "paused":
            running.pausedAt = item.wallMs;
            return true;
        case "resumed":
            await append(state, running, { type: "gap", start: iso(running.pausedAt ?? item.wallMs), end: iso(item.wallMs), reason: "paused" });
            running.pausedAt = undefined;
            return true;
        case "reconnecting":
            running.reconnecting = true;
            update(state, running, { state: "reconnecting" });
            return true;
        case "format-changed":
            await append(state, running, { type: "note", at: iso(state.now()), text: `The camera now captures at ${String(item.width)}×${String(item.height)}.` });
            return true;
        case "controls-changed":
            return true;
        case "end": {
            const reason = STOP_OF_END[item.reason];
            if (reason !== undefined) {
                void stop(state, running.session.id, reason, SYSTEM, item.message);
            }
            return false;
        }
    }
};

const pump = async (state: State, running: Running): Promise<void> => {
    for (;;) {
        const item = await running.reader.next();
        if (item === undefined || !(await take(state, running, item))) {
            return;
        }
    }
};

const auditStart = (state: State, session: WatchingSession, by: WatchBy): void =>
    state.deps.audit({
        actor: by.actor,
        action: "camera.watch.start",
        target: session.camera,
        details: {
            session: session.id,
            camera: session.camera,
            endsAt: session.endsAt,
            ...opt("everySeconds", session.everySeconds),
            ...opt("onChange", session.onChange),
            ...opt("conversationId", session.conversationId),
            wakeOnChange: session.wakeOnChange,
        },
    });

const auditStop = (state: State, session: WatchingSession, actor: AuditActor): void =>
    state.deps.audit({
        actor,
        action: "camera.watch.stop",
        target: session.camera,
        details: {
            session: session.id,
            camera: session.camera,
            reason: session.stopReason ?? "error",
            seconds: Math.round((Date.parse(session.stoppedAt ?? session.startedAt) - Date.parse(session.startedAt)) / 1000),
            frames: session.frames,
            changes: session.changes,
        },
    });

const begin = async (state: State, input: WatchStartInput, by: WatchBy): Promise<WatchingSession> => {
    const settings = await state.deps.settings();
    const everyMs = input.everySeconds === undefined ? (input.onChange === undefined ? DEFAULT_EVERY_MS : undefined) : input.everySeconds * 1000;
    const reader = await state.deps.broker.open(input.camera, {
        ...opt("width", input.width),
        ...opt("height", input.height),
        fps: fpsOf(everyMs, input.onChange),
        by: { ...opt("conversationId", by.conversationId), label: "a watching session" },
    });
    const session = sessionOf(state, input, by, settings);
    try {
        await state.deps.files.writeSession(session);
    } catch (error) {
        reader.close();
        throw error;
    }
    const running: Running = {
        session,
        reader,
        cancelTimer: state.timer(Date.parse(session.endsAt) - state.now(), () => void stop(state, session.id, "time-limit", SYSTEM)),
        keepFramesDays: settings.keepFramesDays,
        everyMs,
        onChange: input.onChange,
        lastIntervalAt: undefined,
        reference: undefined,
        lastWakeAt: undefined,
        pausedAt: undefined,
        reconnecting: false,
        started: false,
        pumping: Promise.resolve(),
        stopping: undefined,
    };
    state.running.set(session.id, running);
    running.pumping = pump(state, running).catch((error: Error) => void stop(state, session.id, "error", SYSTEM, error.message));
    auditStart(state, session, by);
    notify(state);
    return session;
};

const start = async (state: State, input: WatchStartInput, by: WatchBy): Promise<WatchingSession> => {
    if (state.running.size + state.opening >= MAX_RUNNING) {
        throw new CameraRefused(409, `${String(MAX_RUNNING)} watching sessions are running already, the most at once: stop one first.`);
    }
    state.opening += 1;
    try {
        return await begin(state, input, by);
    } finally {
        state.opening -= 1;
    }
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

const finish = async (state: State, running: Running, reason: WatchingStopReason, actor: AuditActor, message: string | undefined): Promise<WatchingSession> => {
    const { id } = running.session;
    running.cancelTimer();
    running.reader.close();
    await bounded(state, running.pumping, SETTLE_MS);
    if (running.keepFramesDays === 0 && running.session.frames > 0) {
        await persist(state, id, state.deps.files.removeFrames(id));
        await append(state, running, { type: "note", at: iso(state.now()), text: "The frames were removed as the session stopped (camera.keepFramesDays is 0)." });
    }
    const at = iso(state.now());
    await append(state, running, { type: "stopped", at, reason, ...opt("message", message) });
    const session: WatchingSession = { ...running.session, state: "stopped", stoppedAt: at, stopReason: reason };
    await persist(state, id, state.deps.files.writeSession(session));
    running.session = session;
    state.running.delete(id);
    auditStop(state, session, actor);
    notify(state);
    return session;
};

const stop = (state: State, id: string, reason: WatchingStopReason, actor: AuditActor = SYSTEM, message?: string): Promise<WatchingSession | undefined> => {
    const running = state.running.get(id);
    if (running === undefined) {
        return state.deps.files.readSession(id);
    }
    running.stopping ??= finish(state, running, reason, actor, message);
    return running.stopping;
};

const get = async (state: State, id: string): Promise<WatchingSession | undefined> => state.running.get(id)?.session ?? (await state.deps.files.readSession(id));

const list = async (state: State): Promise<WatchingSession[]> => {
    const stored = (await state.deps.files.sessions()).filter((session) => !state.running.has(session.id));
    const all = [...[...state.running.values()].map((running) => running.session), ...stored];
    return all.toSorted((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, LIST_MAX);
};

// When an event happened: a gap by its end, everything else by its `at`.
const timeOf = (event: WatchEvent): string => (event.type === "gap" ? event.end : event.at);

const events = async (state: State, id: string, ask: Omit<WatchEventsInput, "id">): Promise<WatchEventsRead | undefined> => {
    const session = await get(state, id);
    if (session === undefined) {
        return undefined;
    }
    const all = await state.deps.files.events(id);
    const after = ask.since === undefined ? all : all.filter((event) => Date.parse(timeOf(event)) > Date.parse(ask.since ?? ""));
    const limit = Math.min(ask.limit ?? EVENTS_DEFAULT, WATCH_EVENTS_MAX);
    return { session, events: after.slice(0, limit), more: after.length > limit };
};

const LEFT_RUNNING = "The sandbox restarted while this session was watching, and a session is not resumed across a restart: start a new one to watch on.";

const recover = async (state: State): Promise<string[]> => {
    const { files } = state.deps;
    const left = (await files.sessions()).filter((session) => session.state !== "stopped" && !state.running.has(session.id));
    const recovered: string[] = [];
    for (const session of left) {
        try {
            const at = iso(state.now());
            await files.append(session.id, { type: "stopped", at, reason: "error", message: LEFT_RUNNING });
            const stopped: WatchingSession = { ...session, state: "stopped", stoppedAt: at, stopReason: "error" };
            await files.writeSession(stopped);
            auditStop(state, stopped, { kind: "system", reason: "daemon restart" });
            recovered.push(session.id);
        } catch (error) {
            state.deps.logger.warn({ err: error, session: session.id }, "watching: a session left running could not be marked stopped");
        }
    }
    if (recovered.length > 0) {
        notify(state);
    }
    return recovered;
};

const expire = async (state: State, before: number): Promise<string[]> => {
    const old = (await state.deps.files.sessions()).filter((session) => session.state === "stopped" && Date.parse(session.stoppedAt ?? session.startedAt) < before);
    for (const session of old) {
        await state.deps.files.removeSession(session.id);
    }
    if (old.length > 0) {
        notify(state);
    }
    return old.map((session) => session.id);
};

// The cameras open now, each counted once across the sizes it is streamed at.
const live = (state: State): CameraLive[] => {
    const byRef = new Map<string, { readers: number; since: number | undefined }>();
    for (const stream of state.deps.broker.streams().filter((open) => open.live)) {
        const seen = byRef.get(stream.ref);
        const since = seen?.since === undefined ? stream.since : stream.since === undefined ? seen.since : Math.min(seen.since, stream.since);
        byRef.set(stream.ref, { readers: (seen?.readers ?? 0) + stream.readers, since });
    }
    return [...byRef].map(([ref, { readers, since }]) => ({ ref, readers, ...opt("since", since === undefined ? undefined : iso(since)) }));
};

export const createWatchingSessions = (deps: WatchingDeps): WatchingSessions => {
    const state: State = { deps, now: deps.now ?? Date.now, timer: deps.timer ?? realTimer, running: new Map(), listeners: new Set(), wake: undefined, opening: 0 };
    return {
        start: (input, by) => start(state, input, by),
        stop: (id, reason, by, message) => stop(state, id, reason, by, message),
        list: () => list(state),
        get: (id) => get(state, id),
        events: (id, ask) => events(state, id, ask),
        live: () => live(state),
        subscribe: (listener) => {
            state.listeners.add(listener);
            const unsubscribe = deps.broker.subscribe(() => listener());
            return () => {
                state.listeners.delete(listener);
                unsubscribe();
            };
        },
        recover: () => recover(state),
        expire: (before) => expire(state, before),
        useWake: (wake) => {
            state.wake = wake;
        },
    };
};
