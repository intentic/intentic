import { createDecipheriv, createHash, createHmac, pbkdf2Sync } from "node:crypto";

// FIREFOX'S OWN ENCRYPTION, READ WITHOUT FIREFOX: the NSS soft token in a profile's key4.db and the logins.json values
// it encrypted (SDR). key4.db holds a global salt and an encrypted "password-check" (`metaData`, id `password`), and
// the login key encrypted under the primary password (`nssPrivate.a11`, its id in `a102`). Each is a DER
// EncryptedPrivateKeyInfo-like blob: PBES2 (PBKDF2-HMAC-SHA256, AES-256-CBC) from Firefox 75 on, or NSS's
// SHA-1/3DES PBE in the key4.db of Firefox 58 to 74. A login's value names the key it was encrypted with and its cipher:
// 3DES-CBC, or AES-256-CBC from Firefox 144. Pure, node:crypto only, and nothing here ever logs a byte.

/** What a blob that is not what NSS writes throws: the caller says the profile cannot be read, never which byte. */
export class NssFormatError extends Error {
    constructor(what: string) {
        super(`Firefox's key store is not in a shape this version can read (${what}).`);
        this.name = "NssFormatError";
    }
}

// ---- DER, as much as NSS writes ----

const SEQUENCE = 0x30;
const OCTET_STRING = 0x04;
const INTEGER = 0x02;
const OID = 0x06;

interface Der {
    readonly tag: number;
    readonly body: Buffer;
}

interface Tlv {
    readonly node: Der;
    readonly next: number;
}

const tlvAt = (data: Buffer, at: number): Tlv => {
    const tag = data[at];
    const first = data[at + 1];
    if (tag === undefined || first === undefined) {
        throw new NssFormatError("truncated");
    }
    let length = first;
    let start = at + 2;
    if (first & 0x80) {
        const bytes = first & 0x7f;
        if (bytes === 0 || bytes > 4 || start + bytes > data.length) {
            throw new NssFormatError("length");
        }
        length = 0;
        for (let index = 0; index < bytes; index++) {
            length = length * 256 + (data[start + index] ?? 0);
        }
        start += bytes;
    }
    if (start + length > data.length) {
        throw new NssFormatError("truncated");
    }
    return { node: { tag, body: data.subarray(start, start + length) }, next: start + length };
};

/** The one value a buffer holds. */
const derOf = (data: Buffer): Der => tlvAt(data, 0).node;

const expect = (node: Der | undefined, tag: number, what: string): Der => {
    if (node?.tag !== tag) {
        throw new NssFormatError(what);
    }
    return node;
};

const items = (node: Der | undefined, what: string): Der[] => {
    const body = expect(node, SEQUENCE, what).body;
    const out: Der[] = [];
    for (let at = 0; at < body.length; ) {
        const { node: child, next } = tlvAt(body, at);
        out.push(child);
        at = next;
    }
    return out;
};

const octets = (node: Der | undefined, what: string): Buffer => expect(node, OCTET_STRING, what).body;

const integer = (node: Der | undefined, what: string): number => {
    const body = expect(node, INTEGER, what).body;
    if (body.length === 0 || body.length > 6) {
        throw new NssFormatError(what);
    }
    return body.reduce((sum, byte) => sum * 256 + byte, 0);
};

const oid = (node: Der | undefined, what: string): string => {
    const body = expect(node, OID, what).body;
    const head = body[0];
    if (head === undefined) {
        throw new NssFormatError(what);
    }
    const parts = [Math.floor(head / 40), head % 40];
    let value = 0;
    for (const byte of body.subarray(1)) {
        value = value * 128 + (byte & 0x7f);
        if ((byte & 0x80) === 0) {
            parts.push(value);
            value = 0;
        }
    }
    return parts.join(".");
};

// ---- the algorithms ----

const PBES2 = "1.2.840.113549.1.5.13";
const PBKDF2 = "1.2.840.113549.1.5.12";
const PBE_SHA1_3DES = "1.2.840.113549.1.12.5.1.3";
const HMAC_SHA1 = "1.2.840.113549.2.7";
const HMAC_SHA256 = "1.2.840.113549.2.9";
const AES_256_CBC = "2.16.840.1.101.3.4.1.42";
const DES_EDE3_CBC = "1.2.840.113549.3.7";

// PBKDF2's pseudo-random function by its OID; none named is HMAC-SHA1, as RFC 8018 has it.
const prfOf = (name: string): string | undefined => (name === HMAC_SHA256 ? "sha256" : name === HMAC_SHA1 ? "sha1" : undefined);

const sha1 = (...parts: Buffer[]): Buffer => createHash("sha1").update(Buffer.concat(parts)).digest();
const hmacSha1 = (key: Buffer, ...parts: Buffer[]): Buffer => createHmac("sha1", key).update(Buffer.concat(parts)).digest();

// CBC with PKCS#7 padding; a wrong key almost always fails the padding check, which throws.
const cbc = (cipher: "aes-256-cbc" | "des-ede3-cbc", key: Buffer, iv: Buffer, data: Buffer): Buffer => {
    const decipher = createDecipheriv(cipher, key, iv);
    return Buffer.concat([decipher.update(data), decipher.final()]);
};

// NSS's own PBE for key4.db of Firefox 58 to 74: two HMAC-SHA1 rounds over the global salt, password and entry salt.
const sha13des = (params: Der[], data: Buffer, globalSalt: Buffer, password: Buffer): Buffer => {
    const entrySalt = octets(params[0], "3DES salt");
    const hashed = sha1(globalSalt, password);
    const padded = Buffer.concat([entrySalt, Buffer.alloc(Math.max(0, 20 - entrySalt.length))]);
    const combined = sha1(hashed, entrySalt);
    const k1 = hmacSha1(combined, padded, entrySalt);
    const k2 = hmacSha1(combined, hmacSha1(combined, padded), entrySalt);
    const k = Buffer.concat([k1, k2]);
    return cbc("des-ede3-cbc", k.subarray(0, 24), k.subarray(k.length - 8), data);
};

// PBES2: PBKDF2 over SHA-1 of the global salt and password, then AES-256-CBC. NSS keeps 14 of the IV's 16 bytes
// after the DER header it wrote in front of them, so a short IV is put back behind that header.
const pbes2 = (params: Der[], data: Buffer, globalSalt: Buffer, password: Buffer): Buffer => {
    const [kdf, scheme] = params;
    const [kdfOid, kdfParams] = items(kdf, "PBES2 kdf");
    if (oid(kdfOid, "PBES2 kdf") !== PBKDF2) {
        throw new NssFormatError("PBES2 kdf");
    }
    const [saltNode, iterationsNode, ...rest] = items(kdfParams, "PBKDF2 parameters");
    const salt = octets(saltNode, "PBKDF2 salt");
    const iterations = integer(iterationsNode, "PBKDF2 iterations");
    const keyLength = rest[0]?.tag === INTEGER ? integer(rest[0], "PBKDF2 key length") : 32;
    const prfNode = rest.find((node) => node.tag === SEQUENCE);
    const prf = prfNode === undefined ? "sha1" : prfOf(oid(items(prfNode, "PBKDF2 prf")[0], "PBKDF2 prf"));
    const [cipherOid, ivNode] = items(scheme, "PBES2 cipher");
    if (prf === undefined || oid(cipherOid, "PBES2 cipher") !== AES_256_CBC || keyLength !== 32 || iterations < 1 || iterations > 10_000_000) {
        throw new NssFormatError("PBES2 parameters");
    }
    const stored = octets(ivNode, "PBES2 iv");
    const iv = stored.length === 16 ? stored : Buffer.concat([Buffer.from([OCTET_STRING, stored.length]), stored]);
    if (iv.length !== 16) {
        throw new NssFormatError("PBES2 iv");
    }
    const key = pbkdf2Sync(sha1(globalSalt, password), salt, iterations, keyLength, prf);
    return cbc("aes-256-cbc", key, iv, data);
};

/**
 * A key4.db blob decrypted with the global salt and the primary password ("" for none). Throws NssFormatError for a
 * blob of another shape, and the cipher's own error for the wrong password.
 */
export const decryptPbe = (blob: Buffer, globalSalt: Buffer, primaryPassword: string): Buffer => {
    const [algorithm, encrypted] = items(derOf(blob), "PBE");
    const [algorithmOid, params] = items(algorithm, "PBE algorithm");
    const data = octets(encrypted, "PBE data");
    const password = Buffer.from(primaryPassword, "utf8");
    switch (oid(algorithmOid, "PBE algorithm")) {
        case PBES2:
            return pbes2(items(params, "PBES2 parameters"), data, globalSalt, password);
        case PBE_SHA1_3DES:
            return sha13des(items(params, "3DES parameters"), data, globalSalt, password);
        default:
            throw new NssFormatError("PBE algorithm");
    }
};

const PASSWORD_CHECK = Buffer.from("password-check");

/** Whether the primary password ("" for none) opens the store: its `password-check` decrypts. */
export const passwordChecks = (check: Buffer, globalSalt: Buffer, primaryPassword: string): boolean => {
    try {
        return decryptPbe(check, globalSalt, primaryPassword).equals(PASSWORD_CHECK);
    } catch (error) {
        if (error instanceof NssFormatError) {
            throw error;
        }
        // allow(silent-catch): the cipher's padding check failing is what a wrong password looks like
        return false;
    }
};

/** The keys key4.db holds, by their id in hex: Firefox 144 keeps a 3DES key and an AES one under the same id. */
export type LoginKeys = ReadonlyMap<string, readonly Buffer[]>;

interface LoginCipher {
    readonly oid: string;
    readonly cipher: "des-ede3-cbc" | "aes-256-cbc";
    readonly keyLength: number;
}

const CIPHERS: readonly LoginCipher[] = [
    { oid: DES_EDE3_CBC, cipher: "des-ede3-cbc", keyLength: 24 },
    { oid: AES_256_CBC, cipher: "aes-256-cbc", keyLength: 32 },
];

/**
 * One logins.json value (`encryptedUsername`, `encryptedPassword`: base64 of DER holding the key's id, the cipher and
 * its IV, and the data), decrypted with the key of that id made for that cipher. Undefined when key4.db has none;
 * throws for a value that does not decrypt.
 */
export const decryptLoginValue = (base64: string, keys: LoginKeys): string | undefined => {
    const [keyIdNode, cipherNode, dataNode] = items(derOf(Buffer.from(base64, "base64")), "login value");
    const [cipherOid, ivNode] = items(cipherNode, "login cipher");
    const named = oid(cipherOid, "login cipher");
    const cipher = CIPHERS.find((candidate) => candidate.oid === named);
    if (cipher === undefined) {
        throw new NssFormatError("login cipher");
    }
    const held = keys.get(octets(keyIdNode, "login key id").toString("hex")) ?? [];
    const key = held.find((candidate) => candidate.length === cipher.keyLength) ?? held.find((candidate) => candidate.length > cipher.keyLength);
    return key === undefined ? undefined : cbc(cipher.cipher, key.subarray(0, cipher.keyLength), octets(ivNode, "login iv"), octets(dataNode, "login data")).toString("utf8");
};
