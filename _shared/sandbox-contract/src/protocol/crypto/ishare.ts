import { gcm } from "@noble/ciphers/aes.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { type ScryptOpts, scryptAsync } from "@noble/hashes/scrypt.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import type { RandomSource } from "./hkem.js";
import { AEAD_KEY_BYTES, AEAD_TAG_BYTES } from "./suites.js";

// ishare/1 (docs/architecture/cryptography.md): what a shared link's copy is encrypted with. A link's recipient has no
// key of its own, so the suite is symmetric: the key travels in the link's fragment, which a browser never sends to a
// server, and the platform that stores the copy holds ciphertext it cannot open.
//
//   link     https://<share origin>/s/<id>#<secret>      secret: 32 random bytes, base64url
//   idSalt   SHA-256("intentic-share/1\0" ‖ id)
//   master   HKDF-SHA256(secret, idSalt, "intentic-share/1 master")                      link and invite shares
//   master   HKDF-SHA256(secret ‖ pw, idSalt, "intentic-share/1 master+password")         password shares
//   pw       scrypt(NFKC(password), "intentic-share/1 password\0" ‖ id ‖ "\0" ‖ pwSalt, N=2^16, r=8, p=1)
//   check    HKDF-SHA256(pw, idSalt, "intentic-share/1 password-check")   the platform keeps SHA-256(check)
//   content  32 random bytes per version, carried (base64url) in that version's manifest
//   blobKey  HKDF-SHA256(key, header salt, "intentic-share/1 blob\0" ‖ blobId)
//            key: the master for a manifest, its version's content key for a file
//
// A blob (one per file, and one for the manifest) is a 32-byte header, then the plaintext in 64 KiB chunks, each sealed
// with AES-256-GCM under blobKey. The header is "ISH1", log2 of the chunk size, three zero bytes and a random 24-byte
// salt; it is every chunk's associated data. Chunk i's nonce is i as an 11-byte big-endian counter, then 1 for the last
// chunk and 0 for any other, as age's STREAM does: chunks cannot be reordered, and a blob cut short fails at its end.
// An empty file is one empty last chunk.
//
// The id is in every derivation, so a secret opens only the share it was made for. The blob id is in its key, so the
// platform cannot hand one file's bytes out as another's. Files are sealed under a content key the manifest carries
// rather than under the master, so a new password (a new master) re-seals the manifest alone, over the very blobs the
// link already holds: what was shared stays what is shared. A new version draws a new content key. A password share needs both halves: the link alone cannot be
// guessed against offline, since the platform hands the ciphertext out only after the check it rate-limits, and the
// platform alone has the check but never the link's secret. Chunks open one at a time, so a viewer can seek in a large
// file by fetching a range (ishareChunkSpan).

export const ISHARE_SUITE = "ishare/1";
export const ISHARE_SECRET_BYTES = 32;
export const ISHARE_PASSWORD_SALT_BYTES = 16;
export const ISHARE_CHUNK_LOG2 = 16;
export const ISHARE_CHUNK_BYTES = 2 ** ISHARE_CHUNK_LOG2;
export const ISHARE_HEADER_BYTES = 32;
// scrypt's work: 64 MiB and about a second in a phone's browser, paid once per password attempt.
export const ISHARE_SCRYPT = { N: 2 ** 16, r: 8, p: 1 } as const;

const MAGIC = utf8ToBytes("ISH1");
const SALT_BYTES = ISHARE_HEADER_BYTES - 8;
const NONCE_COUNTER_BYTES = 11;
const LABEL = "intentic-share/1";
// A share id or blob id: what a URL path segment carries as itself.
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;

const label = (what: string): Uint8Array => utf8ToBytes(`${LABEL} ${what}`);
const fail = (what: string): never => {
    throw new Error(`${ISHARE_SUITE}: ${what}`);
};
const checkedId = (id: string, what: string): string => (ID_PATTERN.test(id) ? id : fail(`${what} is not 1 to 64 characters of A-Z a-z 0-9 _ -`));

/* Text forms. */

// base64url without padding, the form a URL carries.
export const bytesToBase64Url = (bytes: Uint8Array): string => {
    let binary = "";
    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }
    return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
};

// The bytes a base64url string stands for, or undefined when it is not one.
export const base64UrlToBytes = (text: string): Uint8Array | undefined => {
    if (!/^[A-Za-z0-9_-]*$/u.test(text) || text.length % 4 === 1) {
        return undefined;
    }
    const binary = atob(text.replace(/-/gu, "+").replace(/_/gu, "/") + "=".repeat((4 - (text.length % 4)) % 4));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
};

/* Ids and secrets. */

// A fresh share id: 16 random bytes, 22 characters. Minted by the sharer, since every key is bound to it.
export const newShareId = (random: RandomSource = randomBytes): string => bytesToBase64Url(random(16));

// A fresh link secret.
export const newLinkSecret = (random: RandomSource = randomBytes): Uint8Array => random(ISHARE_SECRET_BYTES);

// A fresh content key, for one version's files.
export const newContentKey = (random: RandomSource = randomBytes): Uint8Array => random(AEAD_KEY_BYTES);

// A version's content key from its manifest's text, or undefined when the text is not one.
export const contentKeyFromText = (text: string): Uint8Array | undefined => {
    const bytes = base64UrlToBytes(text);
    return bytes?.length === AEAD_KEY_BYTES ? bytes : undefined;
};

// A fresh salt for a password share's scrypt, stored by the platform and handed to anyone who opens the link.
export const newPasswordSalt = (random: RandomSource = randomBytes): Uint8Array => random(ISHARE_PASSWORD_SALT_BYTES);

// The secret a link's fragment carries, or undefined when the fragment is not one.
export const linkSecretFromText = (fragment: string): Uint8Array | undefined => {
    const bytes = base64UrlToBytes(fragment.replace(/^#/u, ""));
    return bytes?.length === ISHARE_SECRET_BYTES ? bytes : undefined;
};

// The link itself: `<origin>/s/<id>#<secret>`.
export const shareLinkUrl = (origin: string, id: string, secret: Uint8Array): string =>
    `${origin.replace(/\/+$/u, "")}/s/${checkedId(id, "the share id")}#${bytesToBase64Url(secret)}`;

/* Keys. */

const idSalt = (id: string): Uint8Array => sha256(concatBytes(utf8ToBytes(`${LABEL}\u0000`), utf8ToBytes(checkedId(id, "the share id"))));

// What a password contributes: scrypt over it, bound to the share and its salt. Slow on purpose.
export const isharePasswordKey = async (input: {
    readonly id: string;
    readonly password: string;
    readonly salt: Uint8Array;
    readonly onProgress?: (fraction: number) => void;
}): Promise<Uint8Array> => {
    if (input.salt.length !== ISHARE_PASSWORD_SALT_BYTES) {
        fail(`the password salt is ${input.salt.length} bytes, not ${ISHARE_PASSWORD_SALT_BYTES}`);
    }
    const salt = concatBytes(label("password\u0000"), utf8ToBytes(checkedId(input.id, "the share id")), new Uint8Array([0]), input.salt);
    const options: ScryptOpts = { ...ISHARE_SCRYPT, dkLen: AEAD_KEY_BYTES };
    if (input.onProgress !== undefined) {
        options.onProgress = input.onProgress;
    }
    return scryptAsync(utf8ToBytes(input.password.normalize("NFKC")), salt, options);
};

// What a viewer shows the platform to prove it knows the password. The platform keeps only its SHA-256
// (isharePasswordCheckDigest), so it can compare without being able to present it.
export const isharePasswordCheck = (id: string, passwordKey: Uint8Array): Uint8Array =>
    hkdf(sha256, passwordKey, idSalt(id), label("password-check"), AEAD_KEY_BYTES);

// What the platform stores for a password share, and compares a presented check's digest against.
export const isharePasswordCheckDigest = (check: Uint8Array): Uint8Array => sha256(check);

// The key the manifest's key comes from: the link's secret, and the password's key on a password share.
export const ishareMasterKey = (input: { readonly id: string; readonly secret: Uint8Array; readonly passwordKey?: Uint8Array }): Uint8Array => {
    if (input.secret.length !== ISHARE_SECRET_BYTES) {
        fail(`the link secret is ${input.secret.length} bytes, not ${ISHARE_SECRET_BYTES}`);
    }
    return input.passwordKey === undefined
        ? hkdf(sha256, input.secret, idSalt(input.id), label("master"), AEAD_KEY_BYTES)
        : hkdf(sha256, concatBytes(input.secret, input.passwordKey), idSalt(input.id), label("master+password"), AEAD_KEY_BYTES);
};

const blobKey = (key: Uint8Array, blobId: string, salt: Uint8Array): Uint8Array =>
    hkdf(sha256, key, salt, concatBytes(label("blob\u0000"), utf8ToBytes(checkedId(blobId, "the blob id"))), AEAD_KEY_BYTES);

const nonceOf = (index: number, last: boolean): Uint8Array => {
    if (!Number.isSafeInteger(index) || index < 0) {
        fail(`chunk ${index} is not a chunk index`);
    }
    const nonce = new Uint8Array(NONCE_COUNTER_BYTES + 1);
    let rest = index;
    for (let at = NONCE_COUNTER_BYTES - 1; at >= 0 && rest > 0; at -= 1) {
        nonce[at] = rest % 256;
        rest = Math.floor(rest / 256);
    }
    nonce[NONCE_COUNTER_BYTES] = last ? 1 : 0;
    return nonce;
};

/* Sizes. */

// How many chunks a plaintext of `size` bytes is sealed as: one at least, the empty file's empty last chunk.
export const ishareChunkCount = (size: number): number => Math.max(1, Math.ceil(size / ISHARE_CHUNK_BYTES));

// The sealed size of a plaintext of `size` bytes, header included.
export const ishareBlobSize = (size: number): number => ISHARE_HEADER_BYTES + size + ishareChunkCount(size) * AEAD_TAG_BYTES;

// Where one chunk sits in its blob, end exclusive, and whether it is the last.
export interface IshareChunkSpan {
    readonly start: number;
    readonly end: number;
    readonly last: boolean;
}

// Where chunk `index` of a blob whose plaintext is `size` bytes sits: what a viewer asks a Range for to read one chunk.
export const ishareChunkSpan = (size: number, index: number): IshareChunkSpan => {
    const count = ishareChunkCount(size);
    if (!Number.isSafeInteger(index) || index < 0 || index >= count) {
        fail(`chunk ${index} is outside a blob of ${count} chunks`);
    }
    const last = index === count - 1;
    const plain = last ? size - index * ISHARE_CHUNK_BYTES : ISHARE_CHUNK_BYTES;
    const start = ISHARE_HEADER_BYTES + index * (ISHARE_CHUNK_BYTES + AEAD_TAG_BYTES);
    return { start, end: start + plain + AEAD_TAG_BYTES, last };
};

/* Sealing. */

export interface IshareSealer {
    // The 32 bytes the blob starts with.
    readonly header: Uint8Array;
    // Seals the next chunk: exactly ISHARE_CHUNK_BYTES unless it is the last, which may be shorter (or empty). Chunks are
    // sealed in order, and nothing follows the last.
    readonly seal: (chunk: Uint8Array, last: boolean) => Uint8Array;
}

// A sealer for one blob under `key` (the master for a manifest, the version's content key for a file), for a writer
// that streams a file rather than holding it.
export const ishareSealer = (key: Uint8Array, blobId: string, random: RandomSource = randomBytes): IshareSealer => {
    const salt = random(SALT_BYTES);
    const header = concatBytes(MAGIC, new Uint8Array([ISHARE_CHUNK_LOG2, 0, 0, 0]), salt);
    const aead = blobKey(key, blobId, salt);
    let index = 0;
    let done = false;
    return {
        header,
        seal: (chunk, last) => {
            if (done) {
                fail("a chunk after the last one");
            }
            if (chunk.length > ISHARE_CHUNK_BYTES || (!last && chunk.length !== ISHARE_CHUNK_BYTES)) {
                fail(`a ${last ? "last" : "middle"} chunk of ${chunk.length} bytes`);
            }
            const sealed = gcm(aead, nonceOf(index, last), header).encrypt(chunk);
            index += 1;
            done = last;
            return sealed;
        },
    };
};

// A whole plaintext sealed as one blob.
export const ishareSeal = (key: Uint8Array, blobId: string, plaintext: Uint8Array, random: RandomSource = randomBytes): Uint8Array => {
    const sealer = ishareSealer(key, blobId, random);
    const count = ishareChunkCount(plaintext.length);
    const parts: Uint8Array[] = [sealer.header];
    for (let index = 0; index < count; index += 1) {
        parts.push(sealer.seal(plaintext.subarray(index * ISHARE_CHUNK_BYTES, (index + 1) * ISHARE_CHUNK_BYTES), index === count - 1));
    }
    return concatBytes(...parts);
};

/* Opening. */

export interface IshareOpener {
    // Chunk `index`'s plaintext, or undefined when it was changed, is another blob's, or is not where `last` says.
    readonly open: (index: number, sealed: Uint8Array, last: boolean) => Uint8Array | undefined;
}

// An opener for one blob sealed under `key`, from its header, or undefined when the header is not an ishare/1 one.
export const ishareOpener = (key: Uint8Array, blobId: string, header: Uint8Array): IshareOpener | undefined => {
    if (header.length !== ISHARE_HEADER_BYTES || !MAGIC.every((byte, at) => header[at] === byte) || header[4] !== ISHARE_CHUNK_LOG2) {
        return undefined;
    }
    const aead = blobKey(key, blobId, header.subarray(8));
    // A copy, so a caller reusing its buffer cannot change what later chunks are checked against.
    const aad = new Uint8Array(header);
    return {
        open: (index, sealed, last) => {
            try {
                return gcm(aead, nonceOf(index, last), aad).decrypt(sealed);
            } catch {
                // allow(silent-catch): a wrong key, a changed byte or a misplaced chunk fails the tag; that is the refusal.
                return undefined;
            }
        },
    };
};

// A whole blob's plaintext, or undefined when any part of it does not open, including a blob cut short or run long.
export const ishareOpen = (key: Uint8Array, blobId: string, blob: Uint8Array): Uint8Array | undefined => {
    const opener = ishareOpener(key, blobId, blob.subarray(0, ISHARE_HEADER_BYTES));
    if (opener === undefined) {
        return undefined;
    }
    const sealedChunk = ISHARE_CHUNK_BYTES + AEAD_TAG_BYTES;
    const body = blob.length - ISHARE_HEADER_BYTES;
    const count = Math.max(1, Math.ceil(body / sealedChunk));
    const parts: Uint8Array[] = [];
    for (let index = 0; index < count; index += 1) {
        const start = ISHARE_HEADER_BYTES + index * sealedChunk;
        const plain = opener.open(index, blob.subarray(start, Math.min(start + sealedChunk, blob.length)), index === count - 1);
        if (plain === undefined) {
            return undefined;
        }
        parts.push(plain);
    }
    return concatBytes(...parts);
};

// The manifest's blob id for a version: one per version, so a viewer never reads half of an update.
export const ishareManifestBlobId = (version: number): string => `manifest-${version}`;
