import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { download, DownloadMismatch, DownloadRefused } from "./download.js";

// The one downloader against a real loopback server: connections that break, hang or ignore a range are transport facts
// no stubbed fetch reproduces.

const FILE = Buffer.from(Array.from({ length: 200_000 }, (_, index) => index % 251));
const HALF = 80_000;
const sha256 = createHash("sha256").update(FILE).digest("hex");
const integrity = `sha512-${createHash("sha512").update(FILE).digest("base64")}`;

let server: Server;
let base = "";
// Each request's path and range, in order.
let asked: string[] = [];

const whole = (request: IncomingMessage, response: ServerResponse): void => {
    const from = Number(/^bytes=(\d+)-$/u.exec(request.headers.range ?? "")?.[1] ?? 0);
    if (from >= FILE.length) {
        response.writeHead(416, { "content-range": `bytes */${FILE.length}` }).end();
        return;
    }
    response.writeHead(from > 0 ? 206 : 200, { "content-length": String(FILE.length - from) }).end(FILE.subarray(from));
};

const half = (response: ServerResponse, then: () => void): void => {
    response.writeHead(200, { "content-length": String(FILE.length) });
    response.write(FILE.subarray(0, HALF), then);
};

const answers: Record<string, (request: IncomingMessage, response: ServerResponse) => void> = {
    "/file": whole,
    // The first request loses its connection half way; one that asks for the rest gets it.
    "/breaks": (request, response) => (request.headers.range === undefined ? half(response, () => setTimeout(() => response.destroy(), 20)) : whole(request, response)),
    // The same, with a connection that stays open and sends nothing more.
    "/hangs": (request, response) => (request.headers.range === undefined ? half(response, () => undefined) : whole(request, response)),
    "/always-hangs": (_request, response) => half(response, () => undefined),
    // A host that knows nothing of ranges, as GitHub's archives are served.
    "/no-ranges": (_request, response) => response.writeHead(200).end(FILE),
};

beforeAll(async () => {
    server = createServer((request, response) => {
        const path = request.url ?? "";
        const answer = answers[path];
        if (answer === undefined) {
            response.writeHead(404).end("no such file");
            return;
        }
        asked.push(`${path} ${request.headers.range ?? "whole"}`);
        answer(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a server listening on a TCP port reports an AddressInfo.
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
    server.closeAllConnections();
    server.close();
});
beforeEach(() => {
    asked = [];
});

const place = async (part?: Uint8Array): Promise<string> => {
    const dest = join(await mkdtemp(join(tmpdir(), "download-")), "deep", "file.part");
    if (part !== undefined) {
        await download(`${base}/file`, dest);
        await writeFile(dest, part);
        asked = [];
    }
    return dest;
};

const arrivedWhole = async (dest: string): Promise<boolean> => (await readFile(dest)).equals(FILE);

test("a connection that breaks part way is opened again where it stopped, and the digest is of the whole file", async () => {
    const dest = await place();
    const seen: [number, number][] = [];
    await download(`${base}/breaks`, dest, { resume: true, expect: { size: FILE.length, sha256 }, onProgress: (received, total) => seen.push([received, total]) });
    expect(await arrivedWhole(dest)).toBe(true);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toBe("/breaks whole");
    expect(asked[1]).toMatch(/^\/breaks bytes=[1-9]\d*-$/u);
    expect(seen.at(-1)).toEqual([FILE.length, FILE.length]);
});

test("a connection that hangs is dropped and taken up where it stopped", async () => {
    const dest = await place();
    await download(`${base}/hangs`, dest, { resume: true, stallMs: 200, expect: { integrity } });
    expect(await arrivedWhole(dest)).toBe(true);
    expect(asked).toHaveLength(2);
});

test("a download that keeps hanging is given up, saying so; without resume it gets one try", async () => {
    await expect(download(`${base}/always-hangs`, await place(), { stallMs: 100 })).rejects.toThrow("the download stalled (no data for 0 s)");
    expect(asked).toHaveLength(1);
    await expect(download(`${base}/always-hangs`, await place(), { resume: true, stallMs: 100 })).rejects.toThrow("the download stalled (no data for 0 s, 4 times)");
});

test("what an earlier attempt left is continued, and under a host without ranges started over", async () => {
    const continued = await place(FILE.subarray(0, HALF));
    await download(`${base}/file`, continued, { resume: true, expect: { sha256 } });
    expect(await arrivedWhole(continued)).toBe(true);
    const over = await place(FILE.subarray(0, HALF));
    await download(`${base}/no-ranges`, over, { resume: true, expect: { sha256 } });
    expect(await arrivedWhole(over)).toBe(true);
    expect(asked).toEqual([`/no-ranges bytes=${HALF}-`]);
});

test("a file already whole is not fetched again: known by its size, else by the server's answer", async () => {
    const dest = await place(FILE);
    await download(`${base}/file`, dest, { resume: true, expect: { size: FILE.length, sha256 } });
    expect(asked).toEqual([]);
    await download(`${base}/file`, dest, { resume: true, expect: { sha256 } });
    expect(asked).toEqual([`/file bytes=${FILE.length}-`]);
    expect(await arrivedWhole(dest)).toBe(true);
});

test("a part longer than the file is some other file's, and is started over", async () => {
    const longer = Buffer.concat([FILE, Buffer.from("more")]);
    const sized = await place(longer);
    await download(`${base}/file`, sized, { resume: true, expect: { size: FILE.length, sha256 } });
    expect(await arrivedWhole(sized)).toBe(true);
    const unsized = await place(longer);
    await download(`${base}/file`, unsized, { resume: true });
    expect(await arrivedWhole(unsized)).toBe(true);
});

test("a file that is not the one expected is deleted, and the refusal carries what arrived", async () => {
    const dest = await place();
    const refused = await download(`${base}/file`, dest, { resume: true, expect: { size: FILE.length, sha256: "0".repeat(64) } }).catch((error: Error) => error);
    expect(refused).toBeInstanceOf(DownloadMismatch);
    expect(refused).toMatchObject({ size: FILE.length, digest: sha256 });
    expect(existsSync(dest)).toBe(false);
    await expect(download(`${base}/no-ranges`, dest, { expect: { size: FILE.length + 1 } })).rejects.toThrow(DownloadMismatch);
});

test("a server that answers with something else is refused by its status, and nothing is written", async () => {
    const dest = await place();
    const refused = await download(`${base}/gone`, dest, { resume: true }).catch((error: Error) => error);
    expect(refused).toBeInstanceOf(DownloadRefused);
    expect(refused).toMatchObject({ status: 404, message: `${base}/gone answered 404` });
    expect(existsSync(dest)).toBe(false);
});

test("the caller letting go ends the download with its reason, and what arrived stays to be resumed", async () => {
    const dest = await place();
    const letGo = new AbortController();
    const running = download(`${base}/always-hangs`, dest, {
        resume: true,
        signal: letGo.signal,
        onProgress: (received) => received >= HALF && letGo.abort(new Error("stopped by its owner")),
    });
    await expect(running).rejects.toThrow("stopped by its owner");
    expect(asked).toHaveLength(1);
    await download(`${base}/file`, dest, { resume: true, expect: { sha256 } });
    expect(await arrivedWhole(dest)).toBe(true);
});
