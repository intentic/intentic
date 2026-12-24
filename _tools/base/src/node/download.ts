import { createHash, type Hash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open as openFile, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { writeAll } from "./fs.js";

// ONE DOWNLOADER for every file fetched whole to a disk: the machine agent's releases, the engines, the speech and voice
// models, local weights, the editor bundle, the harnesses' Bun. A download that stops part way goes on where it stopped,
// one that hangs is dropped, and one that is not the file asked for is deleted before anything reads it.
//
// `dest` is the file as it arrives, so it is a part file to a caller that renames it into place once this settles: what
// a failed download leaves there is what the next one resumes, and nothing is left there after a mismatch.

/** What the file must turn out to be. Anything else that arrives is deleted, and DownloadMismatch thrown. */
export interface ExpectedFile {
    readonly size?: number | undefined;
    /** In lowercase hex, as release pages and checksum files write it. */
    readonly sha256?: string | undefined;
    /** As npm writes it: `sha512-<base64>`. */
    readonly integrity?: string | undefined;
}

export type DownloadFetch = (url: string, init: { readonly headers: Record<string, string>; readonly signal: AbortSignal }) => Promise<Response>;

export interface DownloadOptions {
    /** Go on from what an earlier attempt left at `dest`, which must then name one set of bytes. */
    readonly resume?: boolean;
    readonly expect?: ExpectedFile | undefined;
    /** Bytes of the file here so far, what an earlier attempt left included, of how many; 0 where the server never says. */
    readonly onProgress?: ((received: number, total: number) => void) | undefined;
    /** The caller letting go. What arrived stays, for a later attempt to resume. */
    readonly signal?: AbortSignal | undefined;
    /** How long a download may go without a byte before it is taken for stalled (STALL_MS); a test's own, shorter. */
    readonly stallMs?: number | undefined;
    readonly fetch?: DownloadFetch | undefined;
}

/** The server answered, with something other than the file. */
export class DownloadRefused extends Error {
    constructor(
        url: string,
        readonly status: number,
    ) {
        super(`${url} answered ${status}`);
    }
}

/** What arrived is not the file expected; it has been deleted. */
export class DownloadMismatch extends Error {
    constructor(
        /** How many bytes arrived. */
        readonly size: number,
        /** Their digest, in the form the expected one is written in; undefined when only a size was expected. */
        readonly digest: string | undefined,
        expected: ExpectedFile,
    ) {
        const wanted = [expected.size === undefined ? undefined : `${expected.size} bytes`, expected.sha256 ?? expected.integrity].filter((part) => part !== undefined);
        super(`what arrived is not the file expected (${[`${size} bytes`, digest].filter((part) => part !== undefined).join(", ")}; expected ${wanted.join(", ")})`);
    }
}

// A connection that answers and then sends nothing: GitHub's CDN does this now and then, and without a watchdog the
// download (and whatever waits on it) waits for ever. Slow is not stalled: any byte resets the clock.
const STALL_MS = 60_000;
// A download that stalled or lost its connection part way is opened again where it stopped, this many times in all, when
// it may resume.
const TRIES = 4;

// A transfer that stopped part way: what arrived is good, and only the rest is missing.
class CutShort extends Error {}

const fileSize = async (path: string): Promise<number> =>
    stat(path).then(
        (info) => info.size,
        // allow(silent-catch): no part file is a download that starts at its first byte
        () => 0,
    );

const newHash = (expected: ExpectedFile | undefined): Hash | undefined =>
    expected?.sha256 !== undefined ? createHash("sha256") : expected?.integrity !== undefined ? createHash("sha512") : undefined;

// The hash an expected file is held to, fed what is on disk already.
const hashOf = async (path: string, expected: ExpectedFile | undefined): Promise<Hash | undefined> => {
    const hash = newHash(expected);
    if (hash !== undefined) {
        for await (const chunk of createReadStream(path)) {
            hash.update(chunk as Buffer);
        }
    }
    return hash;
};

interface Opened {
    readonly body: ReadableStream<Uint8Array>;
    // The whole file's size, 0 where the server does not say.
    readonly total: number;
    // Where in the file the body starts: past what is on disk, or at 0 for the whole file again.
    readonly from: number;
}

// The answer to a request for the file from byte `have` on: 206 continues it, 200 is the whole file again, and 416 is a
// range past its end, where the part is the whole file ("whole") unless the server says the file is shorter ("other").
const open = async (url: string, have: number, signal: AbortSignal, fetchFile: DownloadFetch): Promise<Opened | "whole" | "other"> => {
    // Never compressed on the way: a range counts the bytes of what is sent.
    const headers = { "accept-encoding": "identity", ...(have > 0 ? { range: `bytes=${have}-` } : {}) };
    const response = await fetchFile(url, { headers, signal });
    if (response.status === 416 && have > 0) {
        await response.body?.cancel();
        const size = Number(/\/(\d+)$/u.exec(response.headers.get("content-range") ?? "")?.[1]);
        return size < have ? "other" : "whole";
    }
    if (!response.ok || response.body === null) {
        await response.body?.cancel();
        throw new DownloadRefused(url, response.status);
    }
    const from = response.status === 206 ? have : 0;
    // A 206 without a length reports a total of zero, never `have`, or a half-finished download would read as complete; so
    // does a body encoded on the way all the same, whose length is not the file's.
    const length = response.headers.has("content-encoding") ? 0 : Number(response.headers.get("content-length") ?? 0);
    return { body: response.body, total: length > 0 ? from + length : 0, from };
};

// The body's chunks until it ends, `signal` fires (its reason thrown) or the connection breaks (CutShort). The reader is
// cancelled on the signal rather than left to the request's own abort, which does not reach a body already streaming
// everywhere fetch is implemented.
async function* arriving(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    const reader = body.getReader();
    // allow(silent-catch): a stream that already ended or broke has nothing left to cancel
    const stop = (): void => void reader.cancel().catch(() => undefined);
    signal.addEventListener("abort", stop, { once: true });
    try {
        for (;;) {
            // one read at a time IS the transfer
            const read = await reader.read().catch((error: Error) => {
                signal.throwIfAborted();
                throw new CutShort(error.message, { cause: error });
            });
            signal.throwIfAborted();
            if (read.done) {
                return;
            }
            yield read.value;
        }
    } finally {
        signal.removeEventListener("abort", stop);
        stop();
    }
}

interface Arrived {
    readonly size: number;
    readonly hash: Hash | undefined;
}

// The body into `dest` from where it starts in the file, `hash` fed as it goes and `arrived` told how much is here.
const writeBody = async (dest: string, { body, total, from }: Opened, hash: Hash | undefined, signal: AbortSignal, arrived: (size: number, total: number) => void): Promise<Arrived> => {
    let size = from;
    arrived(size, total);
    const file = await openFile(dest, from > 0 ? "a" : "w");
    try {
        for await (const chunk of arriving(body, signal)) {
            // On the disk before the next is asked for, so a transfer that breaks here leaves everything that arrived.
            await writeAll(file, chunk);
            hash?.update(chunk);
            size += chunk.byteLength;
            arrived(size, total);
        }
    } finally {
        await file.close();
    }
    if (size < total) {
        throw new CutShort(`the connection closed after ${size} of ${total} bytes`);
    }
    return { size, hash };
};

// One pass: from where the part file stopped (under resume) to the end. A failure leaves the part file where it is.
const pass = async (url: string, dest: string, options: DownloadOptions): Promise<Arrived> => {
    const { expect, stallMs = STALL_MS, fetch: fetchFile = (from, init) => fetch(from, init) } = options;
    const kept = options.resume === true ? await fileSize(dest) : 0;
    const have = expect?.size !== undefined && kept > expect.size ? 0 : kept;
    const onDisk: Arrived = { size: have, hash: have > 0 ? await hashOf(dest, expect) : newHash(expect) };
    if (have > 0 && have === expect?.size) {
        return onDisk;
    }
    const watchdog = new AbortController();
    const signal = options.signal === undefined ? watchdog.signal : AbortSignal.any([watchdog.signal, options.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const alive = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => watchdog.abort(new CutShort(`no data for ${Math.round(stallMs / 1000)} s`)), stallMs);
    };
    alive();
    try {
        const continued = await open(url, have, signal, fetchFile);
        // A part longer than the file holds some other file's bytes, so it starts over.
        const opened = continued === "other" ? await open(url, 0, signal, fetchFile) : continued;
        if (typeof opened === "string") {
            return onDisk;
        }
        return await writeBody(dest, opened, opened.from > 0 ? onDisk.hash : newHash(expect), signal, (size, total) => {
            alive();
            options.onProgress?.(size, total);
        });
    } catch (error) {
        // An abort surfaces as the runtime's own error; the reason says whose it was.
        throw signal.aborted ? signal.reason : error;
    } finally {
        clearTimeout(timer);
    }
};

// What arrived, held to what was expected.
const check = async (dest: string, { size, hash }: Arrived, expected: ExpectedFile): Promise<void> => {
    const digest = expected.sha256 !== undefined ? hash?.digest("hex") : hash === undefined ? undefined : `sha512-${hash.digest("base64")}`;
    if ((expected.size !== undefined && size !== expected.size) || digest !== (expected.sha256 ?? expected.integrity)) {
        // Not kept: resuming from bytes known to be wrong would fail the same way for ever.
        await rm(dest, { force: true });
        throw new DownloadMismatch(size, digest, expected);
    }
};

/** `url` into `dest`, its folder made first. Settles once the file is whole and, where something was expected, is that. */
export const download = async (url: string, dest: string, options: DownloadOptions = {}): Promise<void> => {
    await mkdir(dirname(dest), { recursive: true });
    // Without resume a second pass would start over and could stop the same way, so it gets one.
    const tries = options.resume === true ? TRIES : 1;
    for (let attempt = 1; ; attempt++) {
        try {
            const arrived = await pass(url, dest, options);
            await check(dest, arrived, options.expect ?? {});
            return;
        } catch (error) {
            if (!(error instanceof CutShort)) {
                throw error;
            }
            if (attempt >= tries) {
                throw new Error(`the download stalled (${error.message}${attempt === 1 ? "" : `, ${attempt} times`})`, { cause: error });
            }
        }
    }
};
