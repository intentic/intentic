import { createHash } from "node:crypto";
import { type CopyFile, type CopyFileResult, FILE_COPY_TAR_TIMEOUT_MS } from "@intentic/sandbox-contract/schemas/device-files";
import { DEVICE_ANSWER_MARGIN_MS, QUICK_CALL_MS } from "../../peers/device-call-deadline.js";

// A file's bytes read off one of the owner's computers over the device link, a chunk per call (schemas/device-files.ts):
// the half of a copy that `devices copy`, the Files page and a file sent on have in common.

// One piece is 2 MiB: a computer that has not taken or handed one over in this long has gone quiet, not slow.
export const CHUNK_DEADLINE_MS = QUICK_CALL_MS;
// Opening a folder's copy packs it, committing one unpacks it: the computer's own bound on that, and its answer.
export const TAR_DEADLINE_MS = FILE_COPY_TAR_TIMEOUT_MS + DEVICE_ANSWER_MARGIN_MS;

// A call's options: the deadline it is waited on for, or the reader leaving.
export interface CallOptions {
    readonly signal: AbortSignal;
}

// What a copy asks of a computer's client.
export interface CopyClient {
    readonly copyFile: (op: CopyFile, options?: CallOptions) => Promise<CopyFileResult>;
}

export const within = (ms: number, signal?: AbortSignal): CallOptions => {
    const deadline = AbortSignal.timeout(ms);
    return { signal: signal === undefined ? deadline : AbortSignal.any([deadline, signal]) };
};

export const closeQuietly = async (client: CopyClient, copy: string): Promise<void> => {
    // closing only tidies the computer's half of a copy that already ended and says why
    await client.copyFile({ op: "close", copy }, within(CHUNK_DEADLINE_MS)).catch(() => undefined);
};

export interface CopySpan {
    /** The file's whole size, as the computer said on opening it. */
    readonly size: number;
    /** The first byte served, the `from` the copy was opened with. */
    readonly from?: number;
    /** The byte to stop before; absent reads to the end. */
    readonly until?: number;
    readonly signal?: AbortSignal | undefined;
}

// An opened copy's bytes as a stream read at the reader's own pace: each pull asks the computer for the next piece. Its
// last piece carries the computer's hash of everything it served, and bytes that do not match it end the stream as an
// error before that piece, so what was read comes up short rather than wrong. A span that stops earlier has no hash.
export const copyStream = (client: CopyClient, copy: string, { size, from = 0, until = size, signal }: CopySpan): ReadableStream<Uint8Array> => {
    const hash = createHash("sha256");
    let offset = from;
    const next = async (): Promise<Uint8Array> => {
        const chunk = await client.copyFile({ op: "get-chunk", copy, offset }, within(CHUNK_DEADLINE_MS, signal));
        const bytes = Buffer.from(chunk.data ?? "", "base64");
        if (bytes.byteLength === 0 && offset < size) {
            throw new Error(`the computer handed over nothing at ${offset} of ${size} bytes`);
        }
        hash.update(bytes);
        const start = offset;
        offset += bytes.byteLength;
        // The last piece is held back until the hash matches, so a wrong copy is always a short one.
        if (offset >= size && chunk.sha256 !== hash.digest("hex")) {
            throw new Error("what arrived is not what the computer read");
        }
        const slice = offset > until ? bytes.subarray(0, until - start) : bytes;
        return new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength);
    };
    return new ReadableStream<Uint8Array>({
        pull: async (controller) => {
            try {
                const bytes = await next();
                controller.enqueue(bytes);
                if (offset < until) {
                    return;
                }
                await closeQuietly(client, copy);
                controller.close();
            } catch (error) {
                await closeQuietly(client, copy);
                controller.error(error);
            }
        },
        cancel: async () => {
            await closeQuietly(client, copy);
        },
    });
};
