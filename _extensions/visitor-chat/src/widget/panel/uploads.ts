import type { EmbedEndpoint } from "@intentic/sandbox-contract/embed";
import { PART_BYTES_MAX } from "../../limits.js";
import { beginUpload, DoorError, isUnreachable, sendPart, type Thread, type Tokens } from "../transport.js";
import { GateError } from "./gates.js";
import { prepared, renamed } from "./picture.js";

/* A VISITOR'S FILES ON THEIR WAY (2026-12-31). Each starts as it is picked, so it is mostly there by the time its message is
   written, and goes in parts: a public door takes a megabyte at a time, and a connection that drops costs the part it was on.
   What the sandbox asks to wait for is waited for, and a sandbox that is gone is asked again until it is back, by a file still
   wanted. Two at once, so ten pictures on a phone's network arrive one after another rather than all never. */

const AT_ONCE = 2;
// The first part says how fast the network is; quick ones make the next larger.
const FIRST_PART = 256 * 1024;
const QUICK_MS = 900;
const RETRY_FIRST_MS = 1_000;
const RETRY_MOST_MS = 30_000;

export interface UploadHost {
    readonly endpoint: EmbedEndpoint;
    readonly thread: () => Thread;
    /** What a conversation's first call carries, once there is something to carry. */
    readonly tokens: () => Promise<Tokens>;
    /** The door turned the tokens away; there are others to be had. */
    readonly refused: (error: DoorError) => boolean;
    /** The sandbox made room for one, so the conversation is past its check. */
    readonly passed: () => void;
    readonly changed: () => void;
}

/** One file the visitor added. It changes as it goes, and `changed` says so. */
export interface Upload {
    readonly key: string;
    /** As it was picked. */
    readonly source: File;
    readonly name: string;
    readonly type: string;
    readonly size: number;
    readonly width?: number | undefined;
    readonly height?: number | undefined;
    /** Itself, to be shown here without asking the sandbox for it. */
    readonly url: string | undefined;
    /** How much of it is there, 0 to 1. */
    readonly progress: number;
    readonly id: string | undefined;
    readonly problem: Error | undefined;
    /** Its id, once all of it is there. */
    readonly done: Promise<string>;
    readonly cancel: () => void;
}

const wait = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
        const timer = window.setTimeout(resolve, ms);
        const stopped = (): void => {
            window.clearTimeout(timer);
            reject(new Error("cancelled"));
        };
        signal.addEventListener("abort", stopped, { once: true });
    });

const DRAWN = /^(?:image|video|audio)\//;

export const createUploads = (host: UploadHost) => {
    let running = 0;
    const waiting: (() => void)[] = [];
    const turn = async (): Promise<void> => {
        if (running >= AT_ONCE) {
            await new Promise<void>((resolve) => waiting.push(resolve));
        }
        running += 1;
    };
    const over = (): void => {
        running -= 1;
        waiting.shift()?.();
    };
    // One asks for room at a time: the first of a new conversation spends the check the others then stand on.
    let asking: Promise<unknown> = Promise.resolve();

    const send = async (upload: { -readonly [K in keyof Upload]: Upload[K] }, file: File, signal: AbortSignal): Promise<string> => {
        const ready = await prepared(file);
        upload.name = renamed(file.name, file.type, ready.type).slice(0, 200) || "file";
        Object.assign(upload, { type: ready.type, size: ready.file.size, width: ready.width, height: ready.height });
        host.changed();

        let backoff = RETRY_FIRST_MS;
        // One call, made again for as long as nobody was there or the sandbox asked to wait; any other refusal is thrown.
        const insist = async <T>(call: () => Promise<T>): Promise<T> => {
            for (;;) {
                try {
                    const answer = await call();
                    backoff = RETRY_FIRST_MS;
                    return answer;
                } catch (error) {
                    const refusal = error instanceof DoorError ? error : undefined;
                    if (signal.aborted || error instanceof GateError || (refusal !== undefined && !isUnreachable(refusal) && refusal.retryAfter === undefined && !host.refused(refusal))) {
                        throw error;
                    }
                    await wait((refusal?.retryAfter ?? 0) * 1000 || backoff, signal);
                    backoff = Math.min(backoff * 2, RETRY_MOST_MS);
                }
            }
        };
        const begin = (): Promise<string> => {
            const { name, type, size, width, height } = upload;
            const mine = asking.then(() =>
                insist(async () => {
                    const begun = await beginUpload(host.endpoint, await host.tokens(), { ...host.thread(), name, type, size, width, height });
                    host.passed();
                    return begun.id;
                }),
            );
            // whether this one got its room is its own to say; the next one asks either way
            asking = mine.catch(() => undefined);
            return mine;
        };

        let id = await begin();
        let at = 0;
        let part = FIRST_PART;
        let again = 0;
        while (at < upload.size) {
            const started = Date.now();
            try {
                const from = at;
                at = (await insist(() => sendPart(host.endpoint, id, from, ready.file.slice(from, from + part), signal))).offset;
            } catch (error) {
                const refusal = error instanceof DoorError ? error : undefined;
                if (refusal?.offset !== undefined) {
                    // Heard, and its answer was lost on the way back: on from where the file stands.
                    at = refusal.offset;
                    continue;
                }
                if (refusal?.code !== "gone" || again > 1) {
                    throw error;
                }
                // The sandbox started anew and forgot it.
                again += 1;
                id = await begin();
                at = 0;
            }
            if (Date.now() - started < QUICK_MS) {
                part = Math.min(part * 2, PART_BYTES_MAX);
            }
            upload.progress = at / upload.size;
            host.changed();
        }
        return id;
    };

    return (file: File): Upload => {
        const stop = new AbortController();
        const upload: { -readonly [K in keyof Upload]: Upload[K] } = {
            key: crypto.randomUUID(),
            source: file,
            name: file.name,
            type: file.type,
            size: file.size,
            url: DRAWN.test(file.type) ? URL.createObjectURL(file) : undefined,
            progress: 0,
            id: undefined,
            problem: undefined,
            done: Promise.resolve(""),
            cancel: () => {
                stop.abort();
                if (upload.url !== undefined) {
                    URL.revokeObjectURL(upload.url);
                }
            },
        };
        upload.done = (async () => {
            await turn();
            try {
                upload.id = await send(upload, file, stop.signal);
                upload.progress = 1;
                return upload.id;
            } catch (error) {
                upload.problem = error instanceof Error ? error : new Error(String(error));
                throw error;
            } finally {
                over();
                host.changed();
            }
        })();
        // said on the file itself, and by the message that waits for it
        upload.done.catch(() => undefined);
        return upload;
    };
};
