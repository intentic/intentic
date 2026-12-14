import { createHash, createDecipheriv, createCipheriv, hkdfSync, randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { AT_REST_KEY_FILE_ENV } from "@intentic/sandbox-contract/schemas/data-protection";
import { isMissing } from "@intentic/base/errors";
import { parseJsonOr } from "@intentic/base/json";
import { writeFileAtomic } from "@intentic/base/fs";
import { z } from "zod";

export const AT_REST_PREVIOUS_KEY_FILE_ENV = "INTENTIC_AT_REST_PREVIOUS_KEY_FILE";
const MAGIC = "INTENTIC-ENC-v1:";
const EnvelopeSchema = z.object({ keyId: z.string(), iv: z.string(), tag: z.string(), data: z.string() });

export class AtRestKeyError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AtRestKeyError";
    }
}

const keyFromFile = async (path: string): Promise<Buffer> => {
    const bytes = await readFile(path);
    if (bytes.length === 32) {return bytes;}
    const encoded = bytes.toString("utf8").trim();
    if (/^[0-9a-fA-F]{64}$/u.test(encoded)) {return Buffer.from(encoded, "hex");}
    if (/^[A-Za-z0-9+/]{43}=$/u.test(encoded) || /^[A-Za-z0-9+/]{44}$/u.test(encoded)) {
        const key = Buffer.from(encoded, "base64");
        if (key.length === 32) {return key;}
    }
    throw new AtRestKeyError(`at-rest key file ${path} must contain 32 raw bytes, 64 hex digits, or base64 of 32 bytes`);
};

const fingerprint = (key: Buffer): string => createHash("sha256").update(key).digest("hex").slice(0, 16);
const purposeKey = (key: Buffer, purpose: string): Buffer => Buffer.from(hkdfSync("sha256", key, "intentic-at-rest-v1", purpose, 32));

export const atRestActive = (): boolean => Boolean(process.env[AT_REST_KEY_FILE_ENV]);
// The keyring files are here so a key rotation re-seals them too: this sandbox's own keyring keys (which a keyring pinned,
// and a key lost with the old at-rest key would strand every share) and the copies a keyring keeps here.
export const AT_REST_STORES = [
    "sandbox-secrets.json",
    "capability-secrets.json",
    "extension-secrets.json",
    "privacy-vault.json",
    "keyring-keys.json",
    "keyring-copies.json",
    // The sandbox-to-sandbox identity's key seeds and the wake secrets (s2s/identity/identity-keys.ts, s2s/contacts/s2s-secrets.ts).
    "sandbox-identity.json",
    "s2s-secrets.json",
    // The shared links' secrets and master keys (share-links/share-links-store.ts).
    "share-links.json",
] as const;
export const AT_REST_ACCOUNT_STORE = "provider-account-files";
// The message store on the history volume, whose values are sealed one by one (s2s/store/s2s-db.ts), not as one file.
export const AT_REST_S2S_STORE = "s2s.db";
export const isAtRestEnvelope = (text: string): boolean => text.startsWith(MAGIC);
const sameKey = (text: string, currentId: string): boolean => isAtRestEnvelope(text) && EnvelopeSchema.parse(JSON.parse(text.slice(MAGIC.length))).keyId === currentId;

const readDirectory = async (root: string) => readdir(root, { withFileTypes: true }).catch((error) => {
    if (isMissing(error)) {return [];}
    throw error;
});

const migrateAccounts = async (root: string, currentId: string): Promise<void> => {
    const directories = (await readDirectory(root)).filter((entry) => entry.isDirectory());
    const AccountSchema = z.object({ id: z.string(), connectedAt: z.number() });
    for (const directory of directories) {
        const dir = join(root, directory.name);
        const files = await readdir(dir, { withFileTypes: true });
        for (const entry of files.filter((file) => file.isFile() && file.name.endsWith(".json"))) {
            const id = entry.name.slice(0, -".json".length);
            const path = join(dir, entry.name);
            const text = await readFile(path, "utf8");
            const purpose = `provider-account:${basename(dir)}/${id}`;
            const plain = await decryptAtRest(text, purpose);
            if (sameKey(text, currentId)) {continue;}
            let account: unknown;
            try {
                account = JSON.parse(plain);
            } catch {
                continue;
            }
            if (AccountSchema.safeParse(account).data?.id !== id) {continue;}
            if (atRestActive()) {await writeFileAtomic(path, await encryptAtRest(plain, purpose), 0o600, { durable: true });}
        }
    }
};

export const migrateAtRestStores = async (root: string): Promise<void> => {
    const configured = process.env[AT_REST_KEY_FILE_ENV];
    if (!configured) {return;}
    const currentId = fingerprint(await keyFromFile(configured));
    for (const name of AT_REST_STORES) {
        const path = join(root, name);
        let text: string;
        try {
            text = await readFile(path, "utf8");
        } catch (error) {
            if (isMissing(error)) {continue;}
            throw error;
        }
        const plain = await decryptAtRest(text, name);
        if (!sameKey(text, currentId)) {await writeFileAtomic(path, await encryptAtRest(plain, name), 0o600, { durable: true });}
    }
    await migrateAccounts(root, currentId);
};

export const decryptAtRest = async (text: string, purpose: string): Promise<string> => {
    if (!isAtRestEnvelope(text)) {return text;}
    const currentPath = process.env[AT_REST_KEY_FILE_ENV];
    if (!currentPath) {throw new AtRestKeyError(`encrypted ${purpose} requires ${AT_REST_KEY_FILE_ENV}; refusing to read or replace it`);}
    let envelope: z.infer<typeof EnvelopeSchema>;
    try {
        envelope = EnvelopeSchema.parse(JSON.parse(text.slice(MAGIC.length)));
    } catch {
        throw new AtRestKeyError(`encrypted ${purpose} has an invalid envelope; refusing to replace it`);
    }
    for (const path of [currentPath, process.env[AT_REST_PREVIOUS_KEY_FILE_ENV]].filter((value): value is string => Boolean(value))) {
        const key = await keyFromFile(path);
        if (fingerprint(key) !== envelope.keyId) {continue;}
        try {
            const decipher = createDecipheriv("aes-256-gcm", purposeKey(key, purpose), Buffer.from(envelope.iv, "base64"));
            decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
            return Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]).toString("utf8");
        } catch {
            throw new AtRestKeyError(`encrypted ${purpose} failed authentication; refusing to read or replace it`);
        }
    }
    throw new AtRestKeyError(`encrypted ${purpose} needs its original key; set ${AT_REST_PREVIOUS_KEY_FILE_ENV} during rotation; refusing to replace it`);
};

export const encryptAtRest = async (text: string, purpose: string): Promise<string> => {
    const path = process.env[AT_REST_KEY_FILE_ENV];
    if (!path) {return text;}
    const key = await keyFromFile(path);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", purposeKey(key, purpose), iv);
    const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return `${MAGIC}${JSON.stringify({ keyId: fingerprint(key), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") })}\n`;
};

// A sealer over the key files as they stand now, read once, for a store that seals many values in one go (s2s.db: a
// column per row) rather than one file. Text seals to the same `INTENTIC-ENC-v1:` form `encryptAtRest` writes, so either
// opens the other's; bytes seal to a binary form beside it. With no key configured it stores values as they are, as
// every at-rest store does (bytes behind a plain tag, so bytes that happen to start like a sealed value are never read
// as one), and opening a sealed value then refuses rather than answering what it could not read.
export interface AtRestSealer {
    // The current key's id, or undefined when values are stored plain.
    readonly keyId: string | undefined;
    readonly sealText: (text: string, purpose: string) => string;
    readonly openText: (text: string, purpose: string) => string;
    readonly sealBytes: (bytes: Uint8Array, purpose: string) => Buffer;
    readonly openBytes: (bytes: Uint8Array, purpose: string) => Buffer;
    // The key a value is sealed under, or undefined for a plain one: what a re-seal after a rotation compares.
    // How a value sealed under the current key starts, for a query that asks only for the others; undefined with no key.
    readonly sealedPrefix: { readonly text: string; readonly bytes: Buffer } | undefined;
    readonly keyIdOfText: (text: string) => string | undefined;
    readonly keyIdOfBytes: (bytes: Uint8Array) => string | undefined;
}

const BYTES_MAGIC = Buffer.from("INTENTIC-ENCB-v1", "ascii");
const PLAIN_BYTES_MAGIC = Buffer.from("INTENTIC-PLNB-v1", "ascii");
const KEY_ID_LENGTH = 16;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const BYTES_HEADER = BYTES_MAGIC.length + KEY_ID_LENGTH + IV_LENGTH + TAG_LENGTH;

const isSealedBytes = (bytes: Uint8Array): boolean => bytes.length >= BYTES_HEADER && Buffer.from(bytes.subarray(0, BYTES_MAGIC.length)).equals(BYTES_MAGIC);
const isTaggedPlain = (bytes: Uint8Array): boolean => bytes.length >= PLAIN_BYTES_MAGIC.length && Buffer.from(bytes.subarray(0, PLAIN_BYTES_MAGIC.length)).equals(PLAIN_BYTES_MAGIC);

const sealWith = (key: Buffer, purpose: string, plain: Uint8Array) => {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv("aes-256-gcm", purposeKey(key, purpose), iv);
    const data = Buffer.concat([cipher.update(plain), cipher.final()]);
    return { iv, tag: cipher.getAuthTag(), data };
};

const openWith = (key: Buffer, purpose: string, iv: Buffer, tag: Buffer, data: Buffer): Buffer => {
    const decipher = createDecipheriv("aes-256-gcm", purposeKey(key, purpose), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]);
};

export const loadAtRestSealer = async (): Promise<AtRestSealer> => {
    const currentPath = process.env[AT_REST_KEY_FILE_ENV];
    const previousPath = process.env[AT_REST_PREVIOUS_KEY_FILE_ENV];
    const current = currentPath ? await keyFromFile(currentPath) : undefined;
    const previous = currentPath && previousPath ? await keyFromFile(previousPath) : undefined;
    const keys = new Map<string, Buffer>([current, previous].filter((key): key is Buffer => key !== undefined).map((key) => [fingerprint(key), key]));
    const keyFor = (keyId: string, purpose: string): Buffer => {
        if (current === undefined) {
            throw new AtRestKeyError(`encrypted ${purpose} requires ${AT_REST_KEY_FILE_ENV}; refusing to read or replace it`);
        }
        const key = keys.get(keyId);
        if (key === undefined) {
            throw new AtRestKeyError(`encrypted ${purpose} needs its original key; set ${AT_REST_PREVIOUS_KEY_FILE_ENV} during rotation; refusing to replace it`);
        }
        return key;
    };
    const failed = (purpose: string): AtRestKeyError => new AtRestKeyError(`encrypted ${purpose} failed authentication; refusing to read or replace it`);
    const currentId = current === undefined ? undefined : fingerprint(current);
    return {
        keyId: currentId,
        sealedPrefix:
            currentId === undefined ? undefined : { text: `${MAGIC}{"keyId":"${currentId}",`, bytes: Buffer.concat([BYTES_MAGIC, Buffer.from(currentId, "ascii")]) },
        sealText: (text, purpose) => {
            if (current === undefined) {
                return text;
            }
            const { iv, tag, data } = sealWith(current, purpose, Buffer.from(text, "utf8"));
            return `${MAGIC}${JSON.stringify({ keyId: fingerprint(current), iv: iv.toString("base64"), tag: tag.toString("base64"), data: data.toString("base64") })}\n`;
        },
        openText: (text, purpose) => {
            if (!isAtRestEnvelope(text)) {
                return text;
            }
            const parsed = EnvelopeSchema.safeParse(parseJsonOr(text.slice(MAGIC.length), undefined));
            if (!parsed.success) {
                throw new AtRestKeyError(`encrypted ${purpose} has an invalid envelope; refusing to replace it`);
            }
            const { keyId, iv, tag, data } = parsed.data;
            try {
                return openWith(keyFor(keyId, purpose), purpose, Buffer.from(iv, "base64"), Buffer.from(tag, "base64"), Buffer.from(data, "base64")).toString("utf8");
            } catch (error) {
                throw error instanceof AtRestKeyError ? error : failed(purpose);
            }
        },
        sealBytes: (bytes, purpose) => {
            if (current === undefined) {
                return Buffer.concat([PLAIN_BYTES_MAGIC, bytes]);
            }
            const { iv, tag, data } = sealWith(current, purpose, bytes);
            return Buffer.concat([BYTES_MAGIC, Buffer.from(fingerprint(current), "ascii"), iv, tag, data]);
        },
        openBytes: (bytes, purpose) => {
            if (isTaggedPlain(bytes)) {
                return Buffer.from(bytes.subarray(PLAIN_BYTES_MAGIC.length));
            }
            if (!isSealedBytes(bytes)) {
                return Buffer.from(bytes);
            }
            const sealed = Buffer.from(bytes);
            let at = BYTES_MAGIC.length;
            const keyId = sealed.subarray(at, (at += KEY_ID_LENGTH)).toString("ascii");
            const iv = sealed.subarray(at, (at += IV_LENGTH));
            const tag = sealed.subarray(at, (at += TAG_LENGTH));
            try {
                return openWith(keyFor(keyId, purpose), purpose, iv, tag, sealed.subarray(at));
            } catch (error) {
                throw error instanceof AtRestKeyError ? error : failed(purpose);
            }
        },
        keyIdOfText: (text) => (isAtRestEnvelope(text) ? (EnvelopeSchema.safeParse(parseJsonOr(text.slice(MAGIC.length), undefined)).data?.keyId ?? "") : undefined),
        keyIdOfBytes: (bytes) => (isSealedBytes(bytes) ? Buffer.from(bytes.subarray(BYTES_MAGIC.length, BYTES_MAGIC.length + KEY_ID_LENGTH)).toString("ascii") : undefined),
    };
};
