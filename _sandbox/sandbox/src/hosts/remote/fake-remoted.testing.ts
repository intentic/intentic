import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mediaFrame, monoAt } from "./device-frames.testing.js";

// A device's remoted on a real Unix socket, the way netd serves the device's. Not part of the build.

export type Handler = (request: IncomingMessage, response: ServerResponse) => void;

export const answerJson = (response: ServerResponse, status: number, body: unknown): void => {
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
};

export const startRemoted = async () => {
    const dir = await mkdtemp(join(tmpdir(), "fake-remoted-"));
    const remoted = {
        dir,
        socket: join(dir, "rog.sock"),
        // Each `…/stream` request remoted saw, and whether its connection has closed.
        streams: [] as { readonly url: string; closed: boolean }[],
        handle: ((_request, response) => response.writeHead(404).end()) as Handler,
        close: async (): Promise<void> => {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await rm(dir, { recursive: true, force: true });
        },
    };
    const server = createServer((request, response) => {
        if (request.url?.includes("/stream?") === true) {
            const seen = { url: request.url, closed: false };
            remoted.streams.push(seen);
            request.socket.on("close", () => {
                seen.closed = true;
            });
        }
        remoted.handle(request, response);
    });
    await new Promise<void>((resolve) => server.listen(remoted.socket, resolve));
    return remoted;
};

export type FakeRemoted = Awaited<ReturnType<typeof startRemoted>>;

// `media` in turn, over and over, each `everyMs` of the computer's clock after the last, until the reader hangs up; or
// `frames` of them and then `after`.
export const playing =
    (contentType: string, hello: Buffer, media: readonly Uint8Array[], everyMs: number, options: { readonly frames?: number; readonly after?: (response: ServerResponse) => void } = {}): Handler =>
    (_request, response) => {
        response.writeHead(200, { "content-type": contentType });
        response.write(hello);
        let seq = 0;
        const timer = setInterval(() => {
            if (response.destroyed || seq === options.frames) {
                clearInterval(timer);
                options.after?.(response);
                return;
            }
            response.write(mediaFrame(seq, monoAt(seq * everyMs), media[seq % media.length] ?? new Uint8Array()));
            seq += 1;
        }, 2);
        response.on("close", () => clearInterval(timer));
    };
