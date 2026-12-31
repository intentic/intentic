import { type IncomingMessage, request as send, type ServerResponse } from "node:http";
import { errorMessage } from "@intentic/base/errors";
import { within } from "@intentic/base/async";
import { extensionOfPath } from "../extension-of-path.js";
import type { LiveRoom, ThreadHost } from "./thread-host.js";

/* A REQUEST'S WAY TO THE THREAD ITS EXTENSION RUNS ON. Bytes are piped, never read. A request that finds its extension
 * starting, moving or its thread silent waits for it to serve again, so what the caller of any other extension sees of a
 * fault is a slower answer. One that was already inside a thread as it ended is asked again when nothing can have come of
 * it (a read, and of another extension than the one that ended it), and is told so otherwise. */

// Shorter than the /x proxy's own 20 s, so the sentence naming why arrives rather than a stall.
const HELD_MS = 15_000;
const ASKED_AGAIN = 2;
const WHY_MS = 300;
// A read, by the method's own promise.
const READS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

export const refuse = (response: ServerResponse, status: number, error: string): void => {
    if (response.headersSent) {
        response.destroy();
        return;
    }
    response.writeHead(status, { "content-type": "application/json", ...(status === 503 ? { "retry-after": "1" } : {}) });
    response.end(JSON.stringify({ error }));
};

export const routeTo = async (host: ThreadHost, request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const id = extensionOfPath(new URL(request.url ?? "/", "http://extension.host").pathname);
    if (id === undefined) {
        refuse(response, 404, "not found");
        return;
    }
    const until = performance.now() + HELD_MS;
    for (let asked = 0; ; asked += 1) {
        let where = host.where(id);
        while (where.at === "wait") {
            const left = until - performance.now();
            if (left <= 0 || response.destroyed) {
                refuse(response, 503, `the "${id}" backend is still starting`);
                return;
            }
            // Woken by every change; a thread that turns again by itself changes nothing, so it is looked at too.
            await within(host.moved(), Math.min(left, 250), undefined);
            where = host.where(id);
        }
        if (where.at === "refused") {
            refuse(response, where.status, where.why);
            return;
        }
        const { room } = where;
        room.waiting.set(id, (room.waiting.get(id) ?? 0) + 1);
        const failure = await forward(room, request, response).finally(() => {
            const left = (room.waiting.get(id) ?? 1) - 1;
            if (left === 0) {
                room.waiting.delete(id);
            } else {
                room.waiting.set(id, left);
            }
        });
        if (failure === undefined) {
            return;
        }
        if (room.endedWhy === undefined) {
            // Its sockets close a moment before the thread says how it ended, which is what the caller should hear.
            await within(host.moved(), WHY_MS, undefined);
        }
        if (response.headersSent || response.destroyed || asked >= ASKED_AGAIN || room.culprit === id || !READS.has(request.method ?? "GET")) {
            refuse(response, 503, `the "${id}" backend was stopped before it answered: ${room.endedWhy ?? failure}`);
            return;
        }
    }
};

// Resolves once the answer's headers are on their way, or with why there will be none.
const forward = ({ room, over }: LiveRoom, request: IncomingMessage, response: ServerResponse): Promise<string | undefined> =>
    new Promise((resolve) => {
        const upstream = send({ socketPath: room.socket, method: request.method, path: request.url, headers: request.headers, signal: over.signal }, (answer) => {
            response.writeHead(answer.statusCode ?? 502, answer.rawHeaders);
            answer.pipe(response);
            // Cut short, the caller must not read what arrived as the whole.
            answer.on("error", () => response.destroy());
            answer.on("aborted", () => response.destroy());
            resolve(undefined);
        });
        upstream.on("error", (error) => resolve(errorMessage(error)));
        // The caller left: its extension hears so too.
        response.on("close", () => upstream.destroy());
        // A read asked again has no body left to pipe, and would wait for its end for good.
        if (request.readableEnded) {
            upstream.end();
        } else {
            request.pipe(upstream);
        }
    });
