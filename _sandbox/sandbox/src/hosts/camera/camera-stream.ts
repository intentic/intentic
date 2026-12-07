import type { AuditActor, AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { errorMessage } from "@intentic/base/errors";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import type { SensorHold } from "../remote/remote-access.js";
import type { CameraEndReason, CameraFrameItem, CameraItem, CameraSlot } from "./camera-reader.js";
import type { DeviceCameraFrame } from "./device-camera-frames.js";
import type { CameraRefusal, RemotedCamera } from "./remoted-camera.js";

/* ONE DEVICE STREAM PER CAMERA AND SIZE, SHARED BY EVERY READER OF IT. Opened on the computer when the first reader opens
   and closed the moment the last one closes, so the computer's "watching" notice and its camera light are on exactly
   while something here reads. It holds the device's remoted up (remote-access.ts `holdCamera`) for as long as it lives,
   and keeps the newest frame, which a snapshot asked while it runs takes instead of opening the camera again.

   A stream that drops (the body cut or gone quiet, remoted shutting down or failing, the camera held by another program
   for a moment) is opened again with backoff while readers remain, and they read `reconnecting`, then a `gap` for the
   hole once a frame or a tick is back. The switch going off ends every reader (`revoked`, or `refused` when it was off
   at a reopen), and so does the camera going away for good (`lost`: unplugged and not back). Before the stream was ever
   seen, FIRST_TRIES failures end it instead, saying why: a camera that never opened is not going to by being asked
   forever.

   Each stream is in the audit log as it opens on the computer and as it closes (`device.camera.stream.*`): the camera,
   the conversations that read it, how long it ran. Never a frame. */

// The waits between reopens; the last repeats while readers remain.
export const BACKOFF_MS = [500, 1_000, 2_000, 5_000, 10_000, 20_000, 30_000] as const;
const FIRST_TRIES = 3;

// Who a reader reads for: the conversation whose agent opened it, else what opened it ("host-camera in a terminal"), and
// the person it is when one is known (the editor's preview), for the audit log.
export interface CameraReaderBy {
    readonly conversationId?: string;
    readonly label: string;
    readonly actor?: AuditActor;
}

/** Who a reader is in the audit log. Pure. */
export const readerActor = (by: CameraReaderBy): AuditActor =>
    by.actor ?? (by.conversationId === undefined ? { kind: "system", reason: by.label } : { kind: "agent", conversationId: by.conversationId });

export interface StreamReader {
    readonly slot: CameraSlot;
    readonly by: CameraReaderBy;
}

// What the stream asks the computer for: the size every reader of it shares, and the first reader's rate and quality.
export interface StreamFormat {
    readonly width?: number;
    readonly height?: number;
    readonly fps?: number;
    readonly quality?: number;
}

export interface StreamDeps {
    readonly hold: SensorHold;
    readonly remoted: (uplinkId: string) => RemotedCamera;
    // Resolves after `ms`, or at once when `signal` aborts.
    readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly now: () => number;
    readonly audit: (event: AuditEvent) => void;
    readonly logger: Pick<Logger, "info">;
    // A refusal naming its switch, in the owner's words (camera-listing.ts).
    readonly refusedWords: (device: string, refusal: CameraRefusal) => string;
    // Readers or liveness changed; and the stream closed for good.
    readonly changed: () => void;
    readonly closed: () => void;
}

// What the hello said the stream is.
export interface StreamHeard {
    readonly label: string;
    readonly width: number;
    readonly height: number;
    readonly fps: number;
}

export interface DeviceStream {
    readonly ref: string;
    readonly key: string;
    readonly format: StreamFormat;
    readonly live: () => boolean;
    readonly readers: () => number;
    // When it was first seen on the computer, for the status.
    readonly since: () => number | undefined;
    readonly conversations: () => readonly string[];
    readonly heard: () => StreamHeard | undefined;
    // The newest frame the computer sent while connected, and when it reached this daemon (its own clock).
    readonly newest: () => { readonly frame: CameraFrameItem; readonly receivedAt: number } | undefined;
    readonly add: (reader: StreamReader) => void;
    // The reader closed itself; the last one closes the stream at once.
    readonly remove: (reader: StreamReader) => void;
}

type Verdict = { readonly kind: "go" } | { readonly kind: "end"; readonly reason: CameraEndReason; readonly message?: string } | { readonly kind: "retry"; readonly reason: string };

interface StreamState {
    readonly ref: string;
    readonly key: string;
    readonly device: string;
    readonly camera: string;
    readonly format: StreamFormat;
    readonly deps: StreamDeps;
    readonly readers: Set<StreamReader>;
    readonly abort: AbortController;
    readonly conversations: Set<string>;
    closed: boolean;
    // The current connection's hello was heard.
    connected: boolean;
    // `start` went to the readers.
    started: boolean;
    openedAt: number | undefined;
    heard: StreamHeard | undefined;
    clock: { readonly monoNs: bigint; readonly wallMs: number } | undefined;
    newest: { readonly frame: CameraFrameItem; readonly receivedAt: number } | undefined;
    // Wall time the last frame (or tick) reached, at the computer: where a reconnect's gap starts.
    seenMs: number | undefined;
    // A reconnect's gap, opened when the stream dropped after being seen, closed by the first frame or tick after it.
    gapFrom: number | undefined;
}

const SYSTEM: AuditActor = { kind: "system", reason: "the sandbox's camera broker" };

const broadcast = (state: StreamState, item: Exclude<CameraItem, CameraFrameItem>): void => {
    for (const reader of state.readers) {
        reader.slot.push(item);
    }
};

const wallOf = (state: StreamState, monoNs: bigint): number =>
    state.clock === undefined ? state.deps.now() : state.clock.wallMs + Number(monoNs - state.clock.monoNs) / 1_000_000;

// The hole a reconnect left, closed by the first frame or tick after it.
const closeGap = (state: StreamState, wallMs: number): void => {
    if (state.gapFrom !== undefined) {
        broadcast(state, { type: "gap", fromMs: state.gapFrom, toMs: Math.max(state.gapFrom, wallMs), reason: "reconnecting" });
        state.gapFrom = undefined;
    }
};

const hello = (state: StreamState, frame: Extract<DeviceCameraFrame, { type: "hello" }>): void => {
    const { hello: said } = frame;
    state.clock = { monoNs: BigInt(said.clock.monoNs), wallMs: said.clock.wallMs };
    state.connected = true;
    const before = state.heard;
    state.heard = { label: said.label, width: said.width, height: said.height, fps: said.fps };
    if (!state.started) {
        state.started = true;
        state.openedAt = state.deps.now();
        broadcast(state, { type: "start", ...state.heard });
        const first = state.readers.values().next().value;
        state.deps.audit({
            actor: first === undefined ? SYSTEM : readerActor(first.by),
            action: "device.camera.stream.open",
            target: state.ref,
            details: { camera: state.ref, label: said.label, width: said.width, height: said.height, conversations: [...state.conversations] },
        });
    } else if (before !== undefined && (before.width !== said.width || before.height !== said.height || before.fps !== said.fps)) {
        broadcast(state, { type: "format-changed", width: said.width, height: said.height, fps: said.fps });
    }
    state.deps.changed();
};

const picture = (state: StreamState, frame: Extract<DeviceCameraFrame, { type: "frame" }>): void => {
    const wallMs = wallOf(state, frame.monoNs);
    closeGap(state, wallMs);
    const item: CameraFrameItem = { type: "frame", seq: frame.seq, wallMs, jpeg: frame.jpeg, width: state.heard?.width ?? 0, height: state.heard?.height ?? 0 };
    state.newest = { frame: item, receivedAt: state.deps.now() };
    state.seenMs = wallMs;
    for (const reader of state.readers) {
        reader.slot.frame(item);
    }
};

// What one frame does to the stream, and whether it goes on.
const onFrame = (state: StreamState, frame: DeviceCameraFrame): Verdict => {
    if (frame.type === "hello") {
        hello(state, frame);
    } else if (frame.type === "frame") {
        picture(state, frame);
    } else if (frame.type === "tick") {
        const wallMs = wallOf(state, frame.monoNs);
        closeGap(state, wallMs);
        state.seenMs = Math.max(state.seenMs ?? wallMs, wallMs);
    } else if (frame.type === "event") {
        const { event } = frame;
        if (event.kind === "format-changed") {
            const label = state.heard?.label ?? state.ref;
            state.heard = { label, width: event.width, height: event.height, fps: event.fps };
            broadcast(state, { type: "format-changed", width: event.width, height: event.height, fps: event.fps });
        } else if (event.kind === "controls-changed") {
            broadcast(state, { type: "controls-changed" });
        } else {
            broadcast(state, { type: event.kind, wallMs: state.deps.now() });
        }
    } else if (frame.reason === "revoked") {
        return { kind: "end", reason: "revoked", message: frame.message ?? state.deps.refusedWords(state.device, { ok: false, status: 403, error: "revoked", switch: "seeCamera" }) };
    } else if (frame.reason === "lost" && frame.cut !== true) {
        return { kind: "end", reason: "lost", message: frame.message ?? `"${state.ref}" went away on the computer` };
    } else {
        return { kind: "retry", reason: frame.cut === true ? "the stream from the computer dropped" : (frame.message ?? `the computer ended the stream (${frame.reason})`) };
    }
    return { kind: "go" };
};

// What a refusal to open does: a switch that is off ends the readers, an ask that cannot be served or a camera that is
// not there ends them too (asking again changes nothing), and anything else (no answer, held by another program, would
// not open) is tried again.
const refusedVerdict = (state: StreamState, refused: CameraRefusal): Exclude<Verdict, { kind: "go" }> => {
    if (refused.status === 403) {
        return { kind: "end", reason: "refused", message: state.deps.refusedWords(state.device, refused) };
    }
    if (refused.status === 400 || refused.status === 404 || refused.status === 501) {
        return { kind: "end", reason: refused.status === 404 ? "lost" : "error", message: refused.error };
    }
    return { kind: "retry", reason: refused.error };
};

// One connection, start to drop: what ends it, and whether it was seen at all.
const connectOnce = async (state: StreamState): Promise<{ readonly verdict: Exclude<Verdict, { kind: "go" }>; readonly seen: boolean }> => {
    let uplinkId: string;
    try {
        uplinkId = await state.deps.hold.up();
    } catch (error) {
        return { verdict: { kind: "retry", reason: errorMessage(error) }, seen: false };
    }
    const opened = await state.deps.remoted(uplinkId).stream({ camera: state.camera, ...state.format, signal: state.abort.signal });
    if (!opened.ok) {
        return { verdict: refusedVerdict(state, opened), seen: false };
    }
    let seen = false;
    for await (const frame of opened.frames) {
        const verdict = onFrame(state, frame);
        seen ||= frame.type === "hello";
        if (verdict.kind !== "go") {
            return { verdict, seen };
        }
    }
    return { verdict: { kind: "retry", reason: "the stream from the computer ended" }, seen };
};

const close = (state: StreamState, reason: string): void => {
    if (state.closed) {
        return;
    }
    state.closed = true;
    state.connected = false;
    state.newest = undefined;
    state.abort.abort();
    state.deps.hold.release();
    if (state.openedAt !== undefined) {
        state.deps.audit({
            actor: SYSTEM,
            action: "device.camera.stream.close",
            target: state.ref,
            details: { camera: state.ref, durationMs: state.deps.now() - state.openedAt, reason, conversations: [...state.conversations] },
        });
    }
    state.deps.closed();
    state.deps.changed();
};

const endAll = (state: StreamState, reason: CameraEndReason, message: string | undefined): void => {
    broadcast(state, { type: "end", reason, ...opt("message", message) });
    state.readers.clear();
    close(state, reason);
};

const run = async (state: StreamState): Promise<void> => {
    let failures = 0;
    // allow(product-polling): reconnect backoff after a device stream dropped; each try waits on the stream's own events.
    while (!state.closed) {
        const { verdict, seen } = await connectOnce(state);
        if (state.closed) {
            return;
        }
        if (verdict.kind === "end") {
            endAll(state, verdict.reason, verdict.message);
            return;
        }
        failures = seen ? 0 : failures + 1;
        if (!state.started && failures >= FIRST_TRIES) {
            endAll(state, "error", verdict.reason);
            return;
        }
        if (state.connected) {
            state.connected = false;
            state.newest = undefined;
            state.gapFrom = state.seenMs ?? state.deps.now();
            state.deps.changed();
        }
        state.deps.logger.info({ camera: state.ref, reason: verdict.reason }, "camera: the device stream dropped; opening it again");
        broadcast(state, { type: "reconnecting", wallMs: state.deps.now(), reason: verdict.reason });
        await state.deps.wait(BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)] ?? 30_000, state.abort.signal);
    }
};

/** A camera's device stream at one size, opened now for its first reader. */
export const openDeviceStream = (
    ref: { readonly ref: string; readonly key: string; readonly device: string; readonly camera: string },
    format: StreamFormat,
    deps: StreamDeps,
): DeviceStream => {
    const state: StreamState = {
        ...ref,
        format,
        deps,
        readers: new Set(),
        abort: new AbortController(),
        conversations: new Set(),
        closed: false,
        connected: false,
        started: false,
        openedAt: undefined,
        heard: undefined,
        clock: undefined,
        newest: undefined,
        seenMs: undefined,
        gapFrom: undefined,
    };
    // Started on the next turn, so the first reader is added before anything is seen.
    queueMicrotask(() => {
        void run(state).catch((error: Error) => endAll(state, "error", error.message));
    });
    return {
        ref: ref.ref,
        key: ref.key,
        format,
        live: () => state.connected && !state.closed,
        readers: () => state.readers.size,
        since: () => state.openedAt,
        conversations: () => [...state.conversations],
        heard: () => state.heard,
        newest: () => (state.connected ? state.newest : undefined),
        add: (reader) => {
            state.readers.add(reader);
            if (reader.by.conversationId !== undefined) {
                state.conversations.add(reader.by.conversationId);
            }
            if (state.heard !== undefined) {
                reader.slot.push({ type: "start", ...state.heard });
                if (state.connected && state.newest !== undefined) {
                    reader.slot.frame(state.newest.frame);
                }
            }
            deps.changed();
        },
        remove: (reader) => {
            if (!state.readers.delete(reader)) {
                return;
            }
            reader.slot.finish("closed");
            if (state.readers.size === 0) {
                close(state, "closed");
            } else {
                deps.changed();
            }
        },
    };
};
