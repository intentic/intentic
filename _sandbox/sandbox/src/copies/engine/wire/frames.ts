import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { AEAD_TAG_BYTES } from "@intentic/sandbox-contract/crypto";

// WHAT ONE SANDBOX ANSWERS ANOTHER WHILE THINGS ARE COPIED, SEALED FRAME BY FRAME, so the relay between them carries bytes
// it cannot read, change, reorder or cut short unnoticed.
//
//   stream   salt (32 random bytes), then frames
//   key      HKDF-SHA256(session key, salt, "intentic-copy/1 stream" ‖ what is answered), so an answer opens only as the
//            answer to the one ask it was made for
//   frame    u32 big-endian length, then AES-256-GCM(codec byte ‖ body)
//   nonce    the frame's number as an 11-byte big-endian counter, then 1 for the last frame and 0 for any other, as age's
//            STREAM does (and ishare/1): a frame taken out, moved or repeated does not open, and an answer that stops
//            without its last frame was cut
//
// Everything here is synchronous and holds one frame at a time: it runs on the copy threads (threads/), and on the
// daemon's own loop only for the small answers.

const LABEL = "intentic-copy/1 stream";
const STREAM_SALT_BYTES = 32;
const LENGTH_BYTES = 4;
// What one frame carries at most, before compression: large enough that sealing costs nothing beside the copy, small
// enough that a thread holding a few of them holds a few megabytes.
export const BLOCK_BYTES = 1024 * 1024;
const FRAME_MAX_BYTES = 1 + BLOCK_BYTES + AEAD_TAG_BYTES;

// `nothing` keeps a quiet stream open: a proxy on the way closes one that says nothing for a minute or two.
const CODEC = { raw: 0, zstd: 1, nothing: 2 } as const;
// The lowest zstd level: about 500 MB/s against the link's tens, for most of what a higher one saves.
const ZSTD = { params: { [constants.ZSTD_c_compressionLevel]: 1 } };
const COMPRESS_FROM_BYTES = 512;
// Compressing has to save at least this much to be worth undoing at the other end.
const WORTH_IT = 0.9;
const SKIP_MAX = 64;

/** An answer that did not arrive whole: `cut` stopped before its end, `forged` holds what its sender never sealed. */
export class StreamBrokenError extends Error {
    constructor(readonly how: "cut" | "forged") {
        super(how === "cut" ? "The connection ended before everything was here." : "What arrived is not what the other sandbox sent.");
        this.name = "StreamBrokenError";
    }
}

export const streamSalt = (): Buffer => randomBytes(STREAM_SALT_BYTES);

/** The key of one answer; `answering` names the session, the route and the ask it answers. */
export const streamKey = (session: Uint8Array, salt: Uint8Array, answering: string): Buffer =>
    Buffer.from(hkdfSync("sha256", session, salt, `${LABEL}\0${answering}`, 32));

const nonceOf = (count: number, last: boolean): Buffer => {
    const nonce = Buffer.alloc(12);
    // The counter's low 48 bits; a stream of 2^48 megabyte frames does not happen.
    nonce.writeUIntBE(count, 5, 6);
    nonce[11] = last ? 1 : 0;
    return nonce;
};

export interface FrameSealer {
    // One frame of at most BLOCK_BYTES, in memory of its own so it can be handed to another thread. `packed` says the
    // bytes are compressed already.
    readonly frame: (body: Uint8Array, packed?: boolean) => Buffer;
    readonly quiet: () => Buffer;
    readonly last: () => Buffer;
}

export const frameSealer = (key: Uint8Array): FrameSealer => {
    let count = 0;
    // Blocks to send as they are before compressing is tried again, doubled each time it did not pay.
    let skip = 0;
    let backoff = 1;
    const seal = (codec: number, body: Uint8Array, last: boolean): Buffer => {
        const cipher = createCipheriv("aes-256-gcm", key, nonceOf(count, last), { authTagLength: AEAD_TAG_BYTES });
        count += 1;
        const size = 1 + body.length + AEAD_TAG_BYTES;
        const out = Buffer.allocUnsafeSlow(LENGTH_BYTES + size);
        out.writeUInt32BE(size, 0);
        out.set(cipher.update(Uint8Array.of(codec)), LENGTH_BYTES);
        out.set(cipher.update(body), LENGTH_BYTES + 1);
        cipher.final();
        out.set(cipher.getAuthTag(), LENGTH_BYTES + 1 + body.length);
        return out;
    };
    const compressed = (body: Uint8Array): Uint8Array | undefined => {
        if (body.length < COMPRESS_FROM_BYTES) {
            return undefined;
        }
        if (skip > 0) {
            skip -= 1;
            return undefined;
        }
        const small = zstdCompressSync(body, ZSTD);
        if (small.length < body.length * WORTH_IT) {
            backoff = 1;
            return small;
        }
        skip = backoff;
        backoff = Math.min(backoff * 2, SKIP_MAX);
        return undefined;
    };
    return {
        frame: (body, packed = false) => {
            if (body.length > BLOCK_BYTES) {
                throw new RangeError("a frame holds at most one block");
            }
            const small = packed ? undefined : compressed(body);
            return small === undefined ? seal(CODEC.raw, body, false) : seal(CODEC.zstd, small, false);
        },
        quiet: () => seal(CODEC.nothing, new Uint8Array(), false),
        last: () => seal(CODEC.nothing, new Uint8Array(), true),
    };
};

export interface FrameOpener {
    // The bodies of the frames a chunk completed, in order.
    readonly push: (chunk: Uint8Array) => Buffer[];
    // Says the stream ended; throws when that was before its last frame.
    readonly end: () => void;
}

/** Opens a stream as it arrives. The salt comes first, so the key is derived here from what `keyFor` makes of it. */
export const frameOpener = (keyFor: (salt: Uint8Array) => Uint8Array): FrameOpener => {
    let key: Uint8Array | undefined;
    let count = 0;
    let done = false;
    // What is being filled: the salt, then in turn a length and a frame.
    let want: "salt" | "length" | "frame" = "salt";
    let held = Buffer.allocUnsafe(STREAM_SALT_BYTES);
    let filled = 0;
    const next = (what: typeof want, bytes: number): void => {
        want = what;
        held = Buffer.allocUnsafe(bytes);
        filled = 0;
    };
    const opened = (sealed: Buffer, last: boolean): Buffer | undefined => {
        const at = sealed.length - AEAD_TAG_BYTES;
        const decipher = createDecipheriv("aes-256-gcm", key ?? new Uint8Array(), nonceOf(count, last), { authTagLength: AEAD_TAG_BYTES });
        decipher.setAuthTag(sealed.subarray(at));
        const plain = decipher.update(sealed.subarray(0, at));
        try {
            decipher.final();
            return plain;
        } catch {
            // the tag does not verify under this nonce: not this frame, or not the last one.
            return undefined;
        }
    };
    const bodyOf = (plain: Buffer): Buffer | undefined => {
        const body = plain.subarray(1);
        switch (plain[0]) {
            case CODEC.raw:
                return body;
            case CODEC.zstd:
                return zstdDecompressSync(body, { maxOutputLength: BLOCK_BYTES });
            case CODEC.nothing:
                return undefined;
            default:
                throw new StreamBrokenError("forged");
        }
    };
    const finished = (): Buffer | undefined => {
        if (want === "salt") {
            key = keyFor(held);
            next("length", LENGTH_BYTES);
            return undefined;
        }
        if (want === "length") {
            const size = held.readUInt32BE(0);
            if (size <= AEAD_TAG_BYTES || size > FRAME_MAX_BYTES) {
                throw new StreamBrokenError("forged");
            }
            next("frame", size);
            return undefined;
        }
        const sealed = held;
        next("length", LENGTH_BYTES);
        // Only an empty frame can be the last one, so trying it as that costs a full frame nothing.
        const last = sealed.length === 1 + AEAD_TAG_BYTES ? opened(sealed, true) : undefined;
        const plain = last ?? opened(sealed, false);
        if (plain === undefined) {
            throw new StreamBrokenError("forged");
        }
        done = last !== undefined;
        count += 1;
        return bodyOf(plain);
    };
    return {
        push: (chunk) => {
            const bodies: Buffer[] = [];
            let at = 0;
            while (at < chunk.length) {
                if (done) {
                    throw new StreamBrokenError("forged");
                }
                const take = Math.min(held.length - filled, chunk.length - at);
                held.set(chunk.subarray(at, at + take), filled);
                filled += take;
                at += take;
                if (filled === held.length) {
                    const body = finished();
                    if (body !== undefined && body.length > 0) {
                        bodies.push(body);
                    }
                }
            }
            return bodies;
        },
        end: () => {
            if (!done) {
                throw new StreamBrokenError("cut");
            }
        },
    };
};
