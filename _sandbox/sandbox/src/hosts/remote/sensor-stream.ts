import { setTimeout as sleep } from "node:timers/promises";
import { errorMessage } from "@intentic/base/errors";
import type { AuditActor, AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type { Logger } from "pino";
import type { DeviceFrame, EndFrame } from "./device-frames.js";
import type { SensorHold } from "./remote-access.js";

/* ONE DEVICE STREAM (a source's sound, a camera at one size), SHARED BY EVERY READER OF IT: what hosts/audio/audio-stream.ts
   and hosts/camera/camera-stream.ts have in common. Opened on the computer when the first reader opens and closed the
   moment the last one closes, so the computer's "listening" or "watching" notice is on exactly while something here
   reads. It holds the device's remoted up (remote-access.ts) for as long as it lives.

   A stream that drops (the body cut or gone quiet, remoted shutting down or failing, the device held by another program
   for a moment) is opened again with backoff while readers remain, and they read `reconnecting`, then a `gap` for the
   hole once something is back. The switch going off ends every reader (`revoked`, or `refused` when it was off at a
   reopen), and so does the device going away for good (`lost`). Before the stream was ever heard or seen, FIRST_TRIES
   failures end it instead, saying why: a computer that never opened it is not going to by being asked forever.

   Each stream is in the audit log as it opens on the computer and as it closes (`device.<what>.stream.*`): the source,
   the conversations that read it, how long it ran. Never what was heard or seen. */

// The waits between reopens; the last repeats while readers remain.
export const BACKOFF_MS = [500, 1_000, 2_000, 5_000, 10_000, 20_000, 30_000] as const;
export const FIRST_TRIES = 3;

// A device name a ref can carry: a native connection's (a card id), never a distro's `rog::wsl:…`.
export const REF_DEVICE = /^[A-Za-z0-9_-]{1,64}$/u;

// Who a reader reads for: the conversation whose agent opened it, else what opened it ("host-audio in a terminal"), and
// the person it is when one is known (the editor's preview), for the audit log.
export interface ReaderBy {
    readonly conversationId?: string;
    readonly label: string;
    readonly actor?: AuditActor;
}

/** Who a reader is in the audit log. Pure. */
export const readerActor = (by: ReaderBy): AuditActor =>
    by.actor ?? (by.conversationId === undefined ? { kind: "system", reason: by.label } : { kind: "agent", conversationId: by.conversationId });

// Why a reader ended: it closed itself, its switch went off mid-stream (`revoked`) or was off (`refused`), the device went
// away for good (`lost`), or the stream failed in a way a reconnect would not fix (`error`).
export type StreamEndReason = "closed" | "revoked" | "refused" | "lost" | "error";

// What every stream tells its readers, whatever it carries.
export type StreamWord =
    | { readonly type: "gap"; readonly fromMs: number; readonly toMs: number; readonly reason: "reconnecting" }
    | { readonly type: "reconnecting"; readonly wallMs: number; readonly reason: string }
    | { readonly type: "end"; readonly reason: StreamEndReason; readonly message?: string };

export interface SensorDeps {
    readonly hold: SensorHold;
    // Resolves after `ms`, or at once when `signal` aborts.
    readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly now: () => number;
    readonly audit: (event: AuditEvent) => void;
    readonly logger: Pick<Logger, "info">;
    // Readers or liveness changed; and the stream closed for good.
    readonly changed: () => void;
    readonly closed: () => void;
}

export interface StreamReader<Sink> {
    readonly sink: Sink;
    readonly by: ReaderBy;
}

interface Refusal {
    readonly ok: false;
    readonly status: number;
    readonly error: string;
}

export interface SensorSpec<Hello, Event, Media extends { readonly type: string }, Sink, Refused extends Refusal> {
    readonly ref: string;
    readonly device: string;
    readonly what: "audio" | "camera";
    // The stream's own fields of an audit entry or a log line: `{ source: ref }`, `{ camera: ref }`.
    readonly named: Readonly<Record<string, string>>;
    readonly open: (uplinkId: string, signal: AbortSignal) => Promise<{ readonly ok: true; readonly frames: AsyncIterable<DeviceFrame<Hello, Event, Media>> } | Refused>;
    // A refusal naming its switch, in the owner's words; and the switch going off, where the computer gave none.
    readonly refusedWords: (refusal: Refused) => string;
    readonly revokedWords: string;
    // A connection's hello; answers what the audit log says of the stream.
    readonly hello: (hello: Hello) => Readonly<Record<string, string | number>>;
    // What a reader that joins once the stream was heard or seen reads first.
    readonly greet: (sink: Sink) => void;
    // One packet or picture, captured at `wallMs`; answers the wall time it reaches.
    readonly media: (frame: Media, wallMs: number, reachedMs: number | undefined) => number;
    readonly tick?: (wallMs: number) => void;
    readonly event: (event: Event, reachedMs: number | undefined) => void;
}

export interface SensorStream<Sink> {
    readonly ref: string;
    readonly live: () => boolean;
    readonly readers: () => number;
    // When it was first heard or seen on the computer, for the status.
    readonly since: () => number | undefined;
    readonly conversations: () => readonly string[];
    readonly add: (reader: StreamReader<Sink>) => void;
    // The reader closed itself; the last one closes the stream at once.
    readonly remove: (reader: StreamReader<Sink>) => void;
}

type Ended = { readonly kind: "end"; readonly reason: StreamEndReason; readonly message: string } | { readonly kind: "retry"; readonly reason: string };

/** Waits `ms`, or until `signal` aborts. */
export const waitOrAbort = async (ms: number, signal: AbortSignal): Promise<void> => {
    // allow(silent-catch): an abort is the stream closing mid-wait, which ends the wait as it should; nothing else rejects
    await sleep(ms, undefined, { signal }).catch(() => undefined);
};

/** A reader's items as `for await` reads them; leaving the loop closes the reader. */
export const readerItems = <Item>(next: () => Promise<Item | undefined>, close: () => void): AsyncIterator<Item> => ({
    next: async () => {
        const item = await next();
        return item === undefined ? { done: true, value: undefined } : { done: false, value: item };
    },
    return: async () => {
        close();
        return { done: true, value: undefined };
    },
});

/** A device stream, opened now for its first reader. `readers` is the set the spec tells its own words to. */
export const openSensorStream = <
    Hello extends { readonly clock: { readonly monoNs: string; readonly wallMs: number } },
    Event,
    Media extends { readonly type: "audio" | "frame"; readonly monoNs: bigint },
    Sink extends { readonly push: (word: StreamWord) => void; readonly finish: (reason: "closed") => void },
    Refused extends Refusal,
>(
    spec: SensorSpec<Hello, Event, Media, Sink, Refused>,
    readers: Set<StreamReader<Sink>>,
    deps: SensorDeps,
): SensorStream<Sink> => {
    const system: AuditActor = { kind: "system", reason: `the sandbox's ${spec.what} broker` };
    const abort = new AbortController();
    const conversations = new Set<string>();
    let closed = false;
    // The current connection's hello was heard.
    let connected = false;
    // When the first hello was heard: the stream was opened, and its readers told what it is.
    let openedAt: number | undefined;
    let clock: { readonly monoNs: bigint; readonly wallMs: number } | undefined;
    // Wall time the stream reached, at the computer: where a gap starts.
    let reachedMs: number | undefined;
    // A reconnect's gap, opened when the stream dropped after being heard, closed by the first thing after it.
    let gapFrom: number | undefined;

    const broadcast = (word: StreamWord): void => {
        for (const reader of readers) {
            reader.sink.push(word);
        }
    };

    // The computer's wall time at `monoNs`, with the hole a reconnect left closed there.
    const arrivedAt = (monoNs: bigint): number => {
        const wallMs = clock === undefined ? deps.now() : clock.wallMs + Number(monoNs - clock.monoNs) / 1_000_000;
        if (gapFrom !== undefined) {
            broadcast({ type: "gap", fromMs: gapFrom, toMs: Math.max(gapFrom, wallMs), reason: "reconnecting" });
            gapFrom = undefined;
        }
        return wallMs;
    };

    const onHello = (hello: Hello): void => {
        clock = { monoNs: BigInt(hello.clock.monoNs), wallMs: hello.clock.wallMs };
        connected = true;
        const details = spec.hello(hello);
        if (openedAt === undefined) {
            openedAt = deps.now();
            for (const reader of readers) {
                spec.greet(reader.sink);
            }
            const opener = readers.values().next().value;
            deps.audit({
                actor: opener === undefined ? system : readerActor(opener.by),
                action: `device.${spec.what}.stream.open`,
                target: spec.ref,
                details: { ...spec.named, ...details, conversations: [...conversations] },
            });
        }
        deps.changed();
    };

    const endOf = (frame: EndFrame): Ended => {
        if (frame.reason === "revoked") {
            return { kind: "end", reason: "revoked", message: frame.message ?? spec.revokedWords };
        }
        if (frame.cut === true) {
            return { kind: "retry", reason: "the stream from the computer dropped" };
        }
        return frame.reason === "lost"
            ? { kind: "end", reason: "lost", message: frame.message ?? `"${spec.ref}" went away on the computer` }
            : { kind: "retry", reason: frame.message ?? `the computer ended the stream (${frame.reason})` };
    };

    // A switch that is off ends the readers, and so does an ask that cannot be served or a device that is not there
    // (asking again changes nothing); anything else (no answer, held by another program, would not open) is tried again.
    const refusedOf = (refused: Refused): Ended => {
        switch (refused.status) {
            case 403:
                return { kind: "end", reason: "refused", message: spec.refusedWords(refused) };
            case 404:
                return { kind: "end", reason: "lost", message: refused.error };
            case 400:
            case 501:
                return { kind: "end", reason: "error", message: refused.error };
            default:
                return { kind: "retry", reason: refused.error };
        }
    };

    // One connection, start to drop: what ended it. `connected` says whether it was heard at all.
    const connectOnce = async (): Promise<Ended> => {
        let uplinkId: string;
        try {
            uplinkId = await deps.hold.up();
        } catch (error) {
            return { kind: "retry", reason: errorMessage(error) };
        }
        const opened = await spec.open(uplinkId, abort.signal);
        if (!opened.ok) {
            return refusedOf(opened);
        }
        for await (const frame of opened.frames) {
            switch (frame.type) {
                case "hello":
                    onHello(frame.hello);
                    break;
                case "tick": {
                    const wallMs = arrivedAt(frame.monoNs);
                    spec.tick?.(wallMs);
                    reachedMs = Math.max(reachedMs ?? wallMs, wallMs);
                    break;
                }
                case "event":
                    spec.event(frame.event, reachedMs);
                    break;
                case "end":
                    return endOf(frame);
                default:
                    reachedMs = spec.media(frame, arrivedAt(frame.monoNs), reachedMs);
            }
        }
        return { kind: "retry", reason: "the stream from the computer ended" };
    };

    const close = (reason: string): void => {
        if (closed) {
            return;
        }
        closed = true;
        abort.abort();
        deps.hold.release();
        if (openedAt !== undefined) {
            deps.audit({
                actor: system,
                action: `device.${spec.what}.stream.close`,
                target: spec.ref,
                details: { ...spec.named, durationMs: deps.now() - openedAt, reason, conversations: [...conversations] },
            });
        }
        deps.closed();
        deps.changed();
    };

    const endAll = (reason: StreamEndReason, message: string): void => {
        broadcast({ type: "end", reason, message });
        readers.clear();
        close(reason);
    };

    const run = async (): Promise<void> => {
        let failures = 0;
        // allow(product-polling): reconnect backoff after a device stream dropped; each try waits on the stream's own events.
        for (;;) {
            if (closed) {
                return;
            }
            const ended = await connectOnce();
            if (closed) {
                return;
            }
            if (ended.kind === "end") {
                endAll(ended.reason, ended.message);
                return;
            }
            failures = connected ? 0 : failures + 1;
            if (openedAt === undefined && failures >= FIRST_TRIES) {
                endAll("error", ended.reason);
                return;
            }
            if (connected) {
                connected = false;
                gapFrom = reachedMs ?? deps.now();
                deps.changed();
            }
            deps.logger.info({ ...spec.named, reason: ended.reason }, `${spec.what}: the device stream dropped; opening it again`);
            broadcast({ type: "reconnecting", wallMs: deps.now(), reason: ended.reason });
            await deps.wait(BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)] ?? 30_000, abort.signal);
        }
    };
    // Started on the next turn, so the first reader is added before anything is heard.
    queueMicrotask(() => {
        void run().catch((error: unknown) => endAll("error", errorMessage(error)));
    });

    return {
        ref: spec.ref,
        live: () => connected && !closed,
        readers: () => readers.size,
        since: () => openedAt,
        conversations: () => [...conversations],
        add: (reader) => {
            readers.add(reader);
            if (reader.by.conversationId !== undefined) {
                conversations.add(reader.by.conversationId);
            }
            if (openedAt !== undefined) {
                spec.greet(reader.sink);
            }
            deps.changed();
        },
        remove: (reader) => {
            if (!readers.delete(reader)) {
                return;
            }
            reader.sink.finish("closed");
            if (readers.size === 0) {
                close("closed");
            } else {
                deps.changed();
            }
        },
    };
};
