import { createCipheriv, createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// A FIREFOX PROFILE MADE IN A TEST: key4.db and logins.json written the way NSS writes them (nss.ts), so the reader is
// tested on files of the real shape without a Firefox. The key store is PBES2 (PBKDF2-HMAC-SHA256, AES-256-CBC, as
// Firefox 75 and later write it) or the SHA-1/3DES PBE of Firefox 58 to 74; the logins are 3DES or AES-256 (Firefox 144).
// Checked against profiles a real Firefox wrote (firefox_decrypt's test data) when this was made.

const KEY_ID = Buffer.from("f8000000000000000000000000000001", "hex");

const tlv = (tag: number, body: Buffer): Buffer => {
    const length = body.length;
    const head = length < 0x80 ? Buffer.from([tag, length]) : length < 0x100 ? Buffer.from([tag, 0x81, length]) : Buffer.from([tag, 0x82, length >> 8, length & 0xff]);
    return Buffer.concat([head, body]);
};
const sequence = (...items: Buffer[]): Buffer => tlv(0x30, Buffer.concat(items));
const octets = (bytes: Buffer): Buffer => tlv(0x04, bytes);
const integer = (value: number): Buffer => {
    const bytes: number[] = [];
    for (let rest = value; rest > 0 || bytes.length === 0; rest = Math.floor(rest / 256)) {
        bytes.unshift(rest % 256);
    }
    return tlv(0x02, Buffer.from((bytes[0] ?? 0) & 0x80 ? [0, ...bytes] : bytes));
};
const oid = (dotted: string): Buffer => {
    const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
    const bytes = [first * 40 + second];
    for (const part of rest) {
        const groups = [part & 0x7f];
        for (let value = Math.floor(part / 128); value > 0; value = Math.floor(value / 128)) {
            groups.unshift((value & 0x7f) | 0x80);
        }
        bytes.push(...groups);
    }
    return tlv(0x06, Buffer.from(bytes));
};

const encrypt = (cipher: "aes-256-cbc" | "des-ede3-cbc", key: Buffer, iv: Buffer, plain: Buffer): Buffer => {
    const encipher = createCipheriv(cipher, key, iv);
    return Buffer.concat([encipher.update(plain), encipher.final()]);
};
const sha1 = (...parts: Buffer[]): Buffer => createHash("sha1").update(Buffer.concat(parts)).digest();

export type StoreScheme = "pbes2" | "sha1-3des";

/** A key4.db blob: `plain` encrypted under the global salt and the primary password, the way `scheme` does it. */
export const pbeBlob = (plain: Buffer, globalSalt: Buffer, password: string, scheme: StoreScheme = "pbes2"): Buffer => {
    const secret = Buffer.from(password, "utf8");
    if (scheme === "pbes2") {
        const salt = randomBytes(32);
        // NSS stores 14 bytes of the IV; the 16 it uses are those behind the DER header 04 0e.
        const iv = randomBytes(14);
        const iterations = password === "" ? 1 : 10_000;
        const key = pbkdf2Sync(sha1(globalSalt, secret), salt, iterations, 32, "sha256");
        const data = encrypt("aes-256-cbc", key, Buffer.concat([Buffer.from([0x04, 0x0e]), iv]), plain);
        const kdf = sequence(oid("1.2.840.113549.1.5.12"), sequence(octets(salt), integer(iterations), integer(32), sequence(oid("1.2.840.113549.2.9"))));
        return sequence(sequence(oid("1.2.840.113549.1.5.13"), sequence(kdf, sequence(oid("2.16.840.1.101.3.4.1.42"), octets(iv)))), octets(data));
    }
    const entrySalt = randomBytes(20);
    const combined = sha1(sha1(globalSalt, secret), entrySalt);
    const hmac = (...parts: Buffer[]): Buffer => createHmac("sha1", combined).update(Buffer.concat(parts)).digest();
    const k = Buffer.concat([hmac(entrySalt, entrySalt), hmac(hmac(entrySalt), entrySalt)]);
    const data = encrypt("des-ede3-cbc", k.subarray(0, 24), k.subarray(k.length - 8), plain);
    return sequence(sequence(oid("1.2.840.113549.1.12.5.1.3"), sequence(octets(entrySalt), integer(1))), octets(data));
};

export interface LoginKeysMade {
    readonly des: Buffer;
    readonly aes: Buffer;
}

/** A logins.json value: `text` encrypted with the 3DES key, or with the AES one as Firefox 144 does. */
export const loginValue = (text: string, keys: LoginKeysMade, cipher: "3des" | "aes" = "3des"): string => {
    const plain = Buffer.from(text, "utf8");
    if (cipher === "aes") {
        const iv = randomBytes(16);
        return sequence(octets(KEY_ID), sequence(oid("2.16.840.1.101.3.4.1.42"), octets(iv)), octets(encrypt("aes-256-cbc", keys.aes, iv, plain))).toString("base64");
    }
    const iv = randomBytes(8);
    return sequence(octets(KEY_ID), sequence(oid("1.2.840.113549.3.7"), octets(iv)), octets(encrypt("des-ede3-cbc", keys.des, iv, plain))).toString("base64");
};

export interface MadeLogin {
    readonly hostname: string;
    readonly username: string;
    readonly password: string;
    readonly cipher?: "3des" | "aes";
}

export interface MadeProfile {
    readonly keys: LoginKeysMade;
    /** The key store left open the way a running Firefox holds it, its newest writes still in key4.db-wal; close it after. */
    readonly running?: DatabaseSync;
}

/**
 * A profile folder at `dir`: key4.db locked with `primaryPassword` ("" for none) and logins.json holding `logins`, plus
 * any raw entries in `extra` (a login out of shape, one left corrupt). With `running`, key4.db stays open in WAL mode.
 */
export const makeProfile = async (
    dir: string,
    logins: readonly MadeLogin[],
    options: { readonly primaryPassword?: string; readonly scheme?: StoreScheme; readonly running?: boolean; readonly extra?: readonly object[] } = {},
): Promise<MadeProfile> => {
    await mkdir(dir, { recursive: true });
    const password = options.primaryPassword ?? "";
    const scheme = options.scheme ?? "pbes2";
    const keys = { des: randomBytes(24), aes: randomBytes(32) };
    const globalSalt = randomBytes(20);
    const db = new DatabaseSync(join(dir, "key4.db"));
    if (options.running === true) {
        db.exec("PRAGMA journal_mode = WAL");
    }
    db.exec("CREATE TABLE metaData (id PRIMARY KEY UNIQUE ON CONFLICT REPLACE, item1, item2); CREATE TABLE nssPrivate (id PRIMARY KEY UNIQUE ON CONFLICT ABORT, a11, a102);");
    db.prepare("INSERT INTO metaData (id, item1, item2) VALUES ('password', ?, ?)").run(globalSalt, pbeBlob(Buffer.from("password-check"), globalSalt, password, scheme));
    const insert = db.prepare("INSERT INTO nssPrivate (id, a11, a102) VALUES (?, ?, ?)");
    insert.run(1, pbeBlob(keys.des, globalSalt, password, scheme), KEY_ID);
    insert.run(2, pbeBlob(keys.aes, globalSalt, password, scheme), KEY_ID);
    const stored = logins.map((login, index) => ({
        id: index + 1,
        hostname: login.hostname,
        httpRealm: null,
        formSubmitURL: login.hostname,
        usernameField: "username",
        passwordField: "password",
        encryptedUsername: loginValue(login.username, keys, login.cipher),
        encryptedPassword: loginValue(login.password, keys, login.cipher),
        guid: `{${String(index)}}`,
        encType: 1,
        timeCreated: 1_700_000_000_000,
        timeLastUsed: 1_700_000_000_000,
        timePasswordChanged: 1_700_000_000_000,
        timesUsed: 1,
    }));
    await writeFile(join(dir, "logins.json"), JSON.stringify({ nextId: stored.length + 1, logins: [...stored, ...(options.extra ?? [])], version: 3 }));
    if (options.running === true) {
        return { keys, running: db };
    }
    db.close();
    return { keys };
};
