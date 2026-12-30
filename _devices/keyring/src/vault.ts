import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isMissing } from "@intentic/base/errors";
import { writeSecretFile } from "@intentic/local-agent";
import {
    KEYRING_KEY_RE,
    KEYRING_PQ_SEED_RE,
    KeyringCaptureItemSchema,
    KeyringInboxItemSchema,
    KeyringPendingNeedSchema,
    KeyringPhoneKeysSchema,
    KeyringPqPublicKeySchema,
    KeyringPublicKeySchema,
    KeyringSecretNameSchema,
    KeyringSignPqPublicKeySchema,
    KeyringSourceSchema,
    KeyringSyncItemSchema,
    KeyringSyncPeerSchema,
    SealedBoxSchema,
} from "@intentic/sandbox-contract/schemas/keyring";
import { z } from "zod";
import type { Dpapi } from "./dpapi.js";
import { BackendConfigSchema, BackendRefSchema, CapturedInfoSchema, EntryInfoSchema, EntryRulesSchema, KeyringSettingsSchema, RemovedInfoSchema, ShareInfoSchema } from "./protocol.js";
import { helloSigned } from "./service/hello-verify.js";

// THE VAULT FILE, `vault.json`. One random 32-byte vault key seals the inner document (every entry with its value, the
// inbox and sync private keys, the sandboxes' keys as they were pinned, the paired keyrings, the password managers'
// settings) under AES-256-GCM. The key itself is stored only wrapped, once per way of unlocking: under a key scrypt
// derives from the recovery key (or a passphrase from before recovery keys), and from the person's master password when
// they set one (`role: "master"`); and under one HKDF derives from a Windows Hello signature over a fixed challenge (Hello
// signs with an RSA key held by the TPM, PKCS#1 v1.5, which is deterministic: the same challenge always gives the same
// signature, and only a Hello gesture produces one), together with a secret kept under DPAPI for the service's own
// account (`hello2`, below).
//
// Beside the sealed part sits an OPEN part, readable while locked: a copy of what the inner document says about names and
// rules (so `list` and `shares` answer while locked, never with a value), the copies already sealed to their sandboxes,
// and what arrived while locked (inbox and sync items, sealed to keys only the inner document holds). A process of this
// user can rewrite the open part; nothing that hands out a value reads it, only the inner document, which it cannot.

const VAULT_AAD = Buffer.from("intentic-keyring/vault/v1", "utf8");
const HELLO_INFO = Buffer.from("intentic-keyring/hello/v1", "utf8");
const HELLO2_INFO = Buffer.from("intentic-keyring/hello/v2", "utf8");
const wrapAad = (method: string): Buffer => Buffer.from(`intentic-keyring/wrap/v1/${method}`, "utf8");

// scrypt at N=2^17, r=8, p=1: 128 MiB and about half a second per try, which is what makes a stolen vault file slow
// to guess at. Kept in each wrap, so a vault written with other figures (a test's) opens with its own.
export const SCRYPT_COST = { N: 2 ** 17, r: 8, p: 1 } as const;
export interface ScryptCost {
    readonly N: number;
    readonly r: number;
    readonly p: number;
}
// What scrypt needs is 128 * N * r bytes; Node refuses anything over its maxmem, whose default (32 MiB) is less.
const scryptMaxmem = (cost: ScryptCost): number => 128 * cost.N * cost.r + 64 * 1024 * 1024;

export const VAULT_KEY_BYTES = 32;
// The longest value an entry holds, in bytes: a released value must fit one sealed box (schemas/keyring.ts), with room
// for a sync item to carry it beside its rules.
export const VALUE_MAX_BYTES = 32 * 1024;

const b64u = z.string().regex(/^[A-Za-z0-9_-]*$/u);
const BoxSchema = z.object({ iv: b64u, tag: b64u, data: b64u }).strict();
export type Box = z.infer<typeof BoxSchema>;

const PassphraseWrapSchema = BoxSchema.extend({
    method: z.literal("passphrase"),
    salt: b64u,
    N: z.number().int().min(2 ** 10).max(2 ** 20),
    r: z.number().int().min(1).max(32),
    p: z.number().int().min(1).max(16),
    // The person's master password (2026-11-09). Absent: the recovery key, a passphrase from before recovery keys, or
    // the Linux service's own secret (service-key.ts).
    role: z.literal("master").optional(),
}).strict();
// X.509 SubjectPublicKeyInfo, DER, base64: a Hello credential's public key as KeyCredential hands it over.
const SpkiSchema = z.string().regex(/^[A-Za-z0-9+/=]+$/u).max(4096);
const HelloV1WrapSchema = BoxSchema.extend({
    method: z.literal("hello"),
    // The KeyCredentialManager credential that signs: `intentic-keyring-<user hash>`.
    credential: z.string().min(1).max(128),
    challenge: b64u,
    // Its public key as Hello returned it, what the service pins. Absent from a wrap made before it was pinned.
    publicKey: SpkiSchema.optional(),
}).strict();
// THE HELLO WRAP SINCE 2026-12-01, which a `hello` wrap is replaced by at its next Hello unlock (passwords/unlocking.ts).
// Its key is HKDF-SHA256(ikm = signature ‖ the DPAPI secret, salt = challenge, info = `intentic-keyring/hello/v2`), the
// secret being 32 random bytes kept in `dpapi` under DPAPI for the service's account (dpapi.ts): with the vault file
// alone, the signature is not enough, so neither a quantum computer factoring the RSA key nor a signature captured on
// its way through the session helper opens it. Its associated data binds the credential and the pinned key
// (`helloAad`), so neither can be swapped under it; and a signature is checked against the pinned key before it is used
// at all. `dpapi` is absent where DPAPI could not protect the secret: the key is then the signature's alone, as a
// `hello` wrap's was, with the pin check and the binding kept. Replaces the `dpapi` method slot, which nothing wrote.
const Hello2WrapSchema = BoxSchema.extend({
    method: z.literal("hello2"),
    credential: z.string().min(1).max(128),
    challenge: b64u,
    publicKey: SpkiSchema,
    dpapi: z.string().regex(/^[A-Za-z0-9+/=]+$/u).max(4096).optional(),
}).strict();
export const WrapSchema = z.discriminatedUnion("method", [PassphraseWrapSchema, HelloV1WrapSchema, Hello2WrapSchema]);
export type Wrap = z.infer<typeof WrapSchema>;
export type HelloV1Wrap = z.infer<typeof HelloV1WrapSchema>;
export type Hello2Wrap = z.infer<typeof Hello2WrapSchema>;
// Either Hello wrap: a vault has at most one.
export type HelloWrap = HelloV1Wrap | Hello2Wrap;

// `pq` (2026-12-01): the pair's ML-KEM-1024 seed, which with the X25519 private key opens post-quantum boxes
// (policy/keyring-seal.ts). Absent from a pair made before, which is completed at the next start (seal) or unlock
// (inbox, sync).
export const KeyPairSchema = z
    .object({ publicKey: z.string().regex(KEYRING_KEY_RE), privateKey: z.string().regex(KEYRING_KEY_RE), pq: z.string().regex(KEYRING_PQ_SEED_RE).optional() })
    .strict();

// A sandbox's keys as the keyring fetched them from its own address when an entry was first shared with it. `sealPq`
// (2026-12-01) is its seal key's post-quantum half, pinned from the same address when the sandbox first showed one;
// `hybridSince` when that sandbox first sent a post-quantum box here, after which a classical one from it is refused.
// `signPq` (2026-12-01) is its signing key's post-quantum half (hsig/1), pinned the same way; once it is, a grant from
// that sandbox without an hsig/1 signature that verifies under it is refused (policy/keyring-seal.ts, rule (d)).
export const SandboxPinSchema = z
    .object({
        sign: KeyringPublicKeySchema,
        seal: KeyringPublicKeySchema,
        fetchedAt: z.number(),
        sealPq: KeyringPqPublicKeySchema.optional(),
        hybridSince: z.number().optional(),
        signPq: KeyringSignPqPublicKeySchema.optional(),
    })
    .strict();
export type SandboxPin = z.infer<typeof SandboxPinSchema>;

// An earlier value of an entry, kept when a capture or a restore replaced it, so a capture can be undone and the app can
// put an old password back.
const HistoryItemSchema = z.object({ value: z.string(), at: z.number(), captured: CapturedInfoSchema.optional() }).strict();
export type HistoryItem = z.infer<typeof HistoryItemSchema>;
// How many earlier values an entry keeps; past it the oldest goes.
export const HISTORY_MAX = 5;

export const StoredEntrySchema = z
    .object({
        name: KeyringSecretNameSchema,
        rules: EntryRulesSchema,
        source: KeyringSourceSchema,
        backend: BackendRefSchema.optional(),
        // Absent for a backed entry, read from its password manager at each use, and for a tombstone.
        value: z.string().optional(),
        shares: z.array(ShareInfoSchema),
        createdAt: z.number(),
        updatedAt: z.number(),
        // The vault's revision at the entry's last change.
        revision: z.number().int().nonnegative(),
        // Removed: kept as a name and a time so a paired keyring learns of the removal instead of sending it back.
        deleted: z.boolean().optional(),
        // The Passwords app's fields (2026-10-19), absent from an entry an older keyring wrote.
        captured: CapturedInfoSchema.optional(),
        fresh: z.boolean().optional(),
        unverified: z.boolean().optional(),
        // The program it went to said it did not work (git's `erase`): the next capture replaces it outright.
        failed: z.boolean().optional(),
        lastUsedAt: z.number().optional(),
        history: z.array(HistoryItemSchema).max(HISTORY_MAX).optional(),
        // Sandboxes the person took it back from: one of their own asks again there, and does not get it by itself.
        notFor: z.array(z.string()).max(200).optional(),
    })
    .strict();
export type StoredEntry = z.infer<typeof StoredEntrySchema>;

// What one capture did, kept ten minutes so the notice's Undo can take it back: the entry as it was before, or none
// when the capture made it.
const UndoRecordSchema = z.object({ name: KeyringSecretNameSchema, at: z.number(), doneAt: z.number(), before: StoredEntrySchema.optional() }).strict();
export type UndoRecord = z.infer<typeof UndoRecordSchema>;
export const UNDO_MAX = 50;

// A paired phone (phone.ts): its keys as the person saw them fingerprinted at pairing, and the sandbox that carried it.
const PhonePinSchema = z.object({ keys: KeyringPhoneKeysSchema, sandbox: z.string(), pairedAt: z.number() }).strict();
export type PhonePin = z.infer<typeof PhonePinSchema>;

// A paired keyring as this one keeps it: its sync key, the post-quantum half once pinned, and when it first sent a
// post-quantum item (after which a classical one from it is refused, policy/keyring-seal.ts).
const SyncPeerSchema = KeyringSyncPeerSchema.extend({ hybridSince: z.number().optional() });
export type SyncPeer = z.infer<typeof SyncPeerSchema>;

// A removed entry as it was, value and history included, kept TRASH_KEEP_MS so Recently deleted can put it back
// (passwords/removed.ts). Its tombstone stays in `entries`, which is what a paired keyring is told.
const TrashedEntrySchema = z.object({ entry: StoredEntrySchema, removedAt: z.number() }).strict();
export type TrashedEntry = z.infer<typeof TrashedEntrySchema>;
export const TRASH_MAX = 500;
export const TRASH_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

const VaultDocumentSchema = z
    .object({
        v: z.literal(1),
        // How many changes this keyring has made (KeyringSyncState.revision).
        revision: z.number().int().nonnegative(),
        entries: z.record(KeyringSecretNameSchema, StoredEntrySchema),
        inbox: KeyPairSchema,
        sync: KeyPairSchema,
        peers: z.array(SyncPeerSchema),
        backends: z.array(BackendConfigSchema),
        pins: z.record(z.string(), SandboxPinSchema),
        // The vault revision each paired keyring was last sent, by its sync key: a change past it is sent next time.
        syncSent: z.record(KeyringPublicKeySchema, z.number().int().min(-1)).optional(),
        // The Passwords app's settings, its capture undo records and its paired phones, absent from an older vault.
        settings: KeyringSettingsSchema.optional(),
        undo: z.array(UndoRecordSchema).max(UNDO_MAX).optional(),
        phones: z.record(z.string(), PhonePinSchema).optional(),
        // Recently deleted (2026-11-09), absent from an older vault.
        trash: z.array(TrashedEntrySchema).max(TRASH_MAX).optional(),
        // The sandboxes that get what they need unasked in Comfort (passwords/callers.ts): the account's own, as the app last
        // said, and those the person let in from Requests. Absent anywhere but on Intentic OS.
        sandboxes: z.object({ own: z.array(z.string()).max(500), allowed: z.array(z.string()).max(500) }).strict().optional(),
    })
    .strict();
export type VaultDocument = z.infer<typeof VaultDocumentSchema>;

const CopySchema = z.object({ name: KeyringSecretNameSchema, sealed: SealedBoxSchema, updatedAt: z.number() }).strict();
export type SealedCopy = z.infer<typeof CopySchema>;

const PendingInboxSchema = z.object({ item: KeyringInboxItemSchema, receivedAt: z.number() }).strict();

// How many items wait at most; past it the oldest go, so a sandbox cannot fill the disk while the vault is locked.
export const PENDING_INBOX_MAX = 32;
export const PENDING_SYNC_MAX = 128;

// A credential seen while locked, kept sealed to the inbox key until the next unlock takes it in.
// `deliberate`: the person ticked Remember in the keyring's own box, so no remember switch is needed to keep it.
const PendingCaptureSchema = z.object({ item: KeyringCaptureItemSchema, receivedAt: z.number(), sandbox: z.string().optional(), deliberate: z.boolean().optional() }).strict();
export type PendingCapture = z.infer<typeof PendingCaptureSchema>;
export const PENDING_CAPTURES_MAX = 500;
export const PENDING_NEEDS_MAX = 100;

const OpenPartSchema = z
    .object({
        entries: z.array(EntryInfoSchema),
        backends: z.array(z.enum(["1password", "bitwarden", "keepassxc"])),
        peers: z.array(SyncPeerSchema),
        revision: z.number().int().nonnegative(),
        copies: z.record(z.string(), z.array(CopySchema)),
        pendingInbox: z.array(PendingInboxSchema).max(PENDING_INBOX_MAX),
        pendingSync: z.array(KeyringSyncItemSchema).max(PENDING_SYNC_MAX),
        // The Passwords app's (2026-10-19): the settings as the inner document holds them, so `state` can say whether
        // remembering is on while locked (never trusted to let anything in: the inner copy decides at take-in), what was
        // captured and asked for while locked, entries looked at while locked, and the paired phones by name.
        settings: KeyringSettingsSchema.optional(),
        pendingCaptures: z.array(PendingCaptureSchema).max(PENDING_CAPTURES_MAX).optional(),
        pendingNeeds: z.array(KeyringPendingNeedSchema).max(PENDING_NEEDS_MAX).optional(),
        pendingSeen: z.array(KeyringSecretNameSchema).max(5000).optional(),
        phones: z.array(z.object({ device: z.string(), label: z.string(), pairedAt: z.number() }).strict()).optional(),
        // Recently deleted as names and rules (2026-11-09), so the app lists it while locked. Never a value.
        trash: z.array(RemovedInfoSchema).max(TRASH_MAX).optional(),
    })
    .strict();
export type OpenPart = z.infer<typeof OpenPartSchema>;

export const VaultFileSchema = z
    .object({
        v: z.literal(1),
        wraps: z.array(WrapSchema).min(1),
        sealed: BoxSchema,
        open: OpenPartSchema,
    })
    .strict();
export type VaultFile = z.infer<typeof VaultFileSchema>;

class VaultError extends Error {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "VaultError";
    }
}

export const newVaultKey = (): Buffer => randomBytes(VAULT_KEY_BYTES);

const sealBox = (key: Buffer, plaintext: Buffer, aad: Buffer): Box => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad);
    const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return { iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), data: data.toString("base64url") };
};

// Undefined for any box that does not open under `key` for `aad`: the wrong passphrase reads exactly like this.
const openBox = (key: Buffer, box: Box, aad: Buffer): Buffer | undefined => {
    try {
        const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "base64url"));
        decipher.setAAD(aad);
        decipher.setAuthTag(Buffer.from(box.tag, "base64url"));
        return Buffer.concat([decipher.update(Buffer.from(box.data, "base64url")), decipher.final()]);
    } catch {
        // GCM says only "does not authenticate", which is the one answer a wrong key gets
        return undefined;
    }
};

export const sealDocument = (key: Buffer, document: VaultDocument): Box => sealBox(key, Buffer.from(JSON.stringify(VaultDocumentSchema.parse(document)), "utf8"), VAULT_AAD);

export const openDocument = (key: Buffer, box: Box): VaultDocument => {
    const plain = openBox(key, box, VAULT_AAD);
    if (plain === undefined) {
        throw new VaultError("The vault does not open with this key: the file was changed or belongs to another keyring.");
    }
    const parsed = VaultDocumentSchema.safeParse(JSON.parse(plain.toString("utf8")));
    if (!parsed.success) {
        throw new VaultError("The vault opened but holds something this keyring does not read: is it a newer version's?");
    }
    return parsed.data;
};

const deriveFromPassphrase = async (passphrase: string, salt: Buffer, cost: ScryptCost): Promise<Buffer> =>
    await new Promise((resolve, reject) => {
        scrypt(passphrase.normalize("NFC"), salt, VAULT_KEY_BYTES, { N: cost.N, r: cost.r, p: cost.p, maxmem: scryptMaxmem(cost) }, (error, derived) =>
            // Bun answers a success with `undefined` where Node says `null`: only an Error is a failure.
            error instanceof Error ? reject(error) : resolve(derived),
        );
    });

export const wrapWithPassphrase = async (vaultKey: Buffer, passphrase: string, cost: ScryptCost = SCRYPT_COST, role?: "master"): Promise<Wrap> => {
    const salt = randomBytes(16);
    const wrapKey = await deriveFromPassphrase(passphrase, salt, cost);
    const wrap: Wrap = { method: "passphrase", salt: salt.toString("base64url"), N: cost.N, r: cost.r, p: cost.p, ...sealBox(wrapKey, vaultKey, wrapAad("passphrase")) };
    return role === undefined ? wrap : { ...wrap, role };
};

/** Whether the person has set a master password: a passphrase wrap of its own beside the recovery key's. */
export const hasMasterPassword = (wraps: readonly Wrap[]): boolean => wraps.some((wrap) => wrap.method === "passphrase" && wrap.role === "master");

// The vault key, or undefined when `passphrase` is not the one it was wrapped with.
export const unwrapPassphrase = async (wraps: readonly Wrap[], passphrase: string): Promise<Buffer | undefined> => {
    for (const wrap of wraps) {
        if (wrap.method === "passphrase") {
            // In the order the file keeps them: a master password's wrap goes first (passwords/unlocking.ts), so the
            // answer typed most often costs one scrypt, and the recovery key the second.
            const wrapKey = await deriveFromPassphrase(passphrase, Buffer.from(wrap.salt, "base64url"), wrap);
            const key = openBox(wrapKey, wrap, wrapAad("passphrase"));
            if (key !== undefined) {
                return key;
            }
        }
    }
    return undefined;
};

export const helloChallenge = (): string => randomBytes(32).toString("base64url");

// The DPAPI secret's length: as long as the vault key it helps wrap.
const HELLO_SECRET_BYTES = 32;

const helloV1WrapKey = (signature: Buffer, challenge: string): Buffer =>
    Buffer.from(hkdfSync("sha256", signature, Buffer.from(challenge, "base64url"), HELLO_INFO, VAULT_KEY_BYTES));

// `secret` undefined: a `hello2` wrap made where DPAPI could not protect one.
const helloWrapKey = (signature: Buffer, secret: Buffer | undefined, challenge: string): Buffer =>
    Buffer.from(hkdfSync("sha256", secret === undefined ? signature : Buffer.concat([signature, secret]), Buffer.from(challenge, "base64url"), HELLO2_INFO, VAULT_KEY_BYTES));

// "intentic-keyring/wrap/v2/hello" ‖ 0x00 ‖ SHA-256(the pinned key's DER) ‖ the credential's name (UTF-8): the hash has
// a fixed length, so the name needs no delimiter.
const helloAad = (credential: string, publicKey: string): Buffer =>
    Buffer.concat([Buffer.from("intentic-keyring/wrap/v2/hello\0", "utf8"), createHash("sha256").update(Buffer.from(publicKey, "base64")).digest(), Buffer.from(credential, "utf8")]);

export interface HelloEnrolment {
    readonly credential: string;
    readonly challenge: string;
    // The credential's signature over `challenge`, which must verify under `publicKey`.
    readonly signature: Buffer;
    readonly publicKey: string;
}

export type HelloWrapping =
    | {
          readonly ok: true;
          readonly wrap: Hello2Wrap;
          // Why the wrap has no DPAPI secret, when it has none.
          readonly withoutDpapi?: string;
      }
    | { readonly ok: false; readonly reason: string };

/**
 * The vault key wrapped for Windows Hello, as a `hello2` wrap: under the signature and a fresh DPAPI secret, or under
 * the signature alone where `dpapi` is absent or fails (said in `withoutDpapi`). Refused for a signature that is not
 * `publicKey`'s, which would make a wrap no Hello gesture ever opens.
 */
export const wrapWithHello = async (vaultKey: Buffer, enrolment: HelloEnrolment, dpapi: Dpapi | undefined): Promise<HelloWrapping> => {
    if (!helloSigned(enrolment.publicKey, enrolment.challenge, enrolment.signature.toString("base64"))) {
        return { ok: false, reason: "the Windows Hello signature does not verify under the key it came with" };
    }
    let secret: Buffer | undefined;
    let blob: string | undefined;
    let withoutDpapi: string | undefined = "DPAPI is not available here";
    if (dpapi !== undefined) {
        secret = randomBytes(HELLO_SECRET_BYTES);
        const kept = await dpapi.protect(secret);
        if (kept.ok) {
            blob = kept.value;
            withoutDpapi = undefined;
        } else {
            secret.fill(0);
            secret = undefined;
            withoutDpapi = kept.reason;
        }
    }
    const box = sealBox(helloWrapKey(enrolment.signature, secret, enrolment.challenge), vaultKey, helloAad(enrolment.credential, enrolment.publicKey));
    secret?.fill(0);
    const wrap: Hello2Wrap = { method: "hello2", credential: enrolment.credential, challenge: enrolment.challenge, publicKey: enrolment.publicKey, ...box };
    if (blob !== undefined) {
        return { ok: true, wrap: { ...wrap, dpapi: blob } };
    }
    return withoutDpapi === undefined ? { ok: true, wrap } : { ok: true, wrap, withoutDpapi };
};

export const isHelloWrap = (wrap: Wrap): wrap is HelloWrap => wrap.method === "hello" || wrap.method === "hello2";

export const helloWrapOf = (wraps: readonly Wrap[]): HelloWrap | undefined => wraps.find(isHelloWrap);

/** Whether a Hello unlock should replace `wrap` with a fresh `hello2` one: a `hello` wrap with a pin, or a `hello2` one made without DPAPI where DPAPI is here now. */
export const helloWrapOutdated = (wrap: HelloWrap, dpapiHere: boolean): boolean => (wrap.method === "hello" ? wrap.publicKey !== undefined : wrap.dpapi === undefined && dpapiHere);

export type HelloUnwrap =
    | { readonly kind: "opened"; readonly key: Buffer }
    // The signature is not the pinned key's over the wrap's challenge: another credential (Hello was reset), or not Hello's.
    | { readonly kind: "not-pinned" }
    // The pinned key's signature, but the DPAPI secret did not come back (another computer, DPAPI's key lost): why.
    | { readonly kind: "no-secret"; readonly reason: string }
    // The signature checked out and the box still did not open: the wrap was changed (its credential, its key, its box).
    | { readonly kind: "closed" };

/**
 * The vault key for a Hello signature. The signature is checked against the wrap's pinned key before anything else, a
 * `hello` wrap's too (2026-12-01; before, any bytes that opened the box were taken). A `hello` wrap with no pinned key,
 * from before keys were pinned, has nothing to check against and opens as it always did.
 */
export const unwrapHello = async (wrap: HelloWrap, signature: Buffer, dpapi: Dpapi | undefined): Promise<HelloUnwrap> => {
    if (wrap.publicKey !== undefined && !helloSigned(wrap.publicKey, wrap.challenge, signature.toString("base64"))) {
        return { kind: "not-pinned" };
    }
    if (wrap.method === "hello") {
        const key = openBox(helloV1WrapKey(signature, wrap.challenge), wrap, wrapAad("hello"));
        return key === undefined ? { kind: "closed" } : { kind: "opened", key };
    }
    let secret: Buffer | undefined;
    if (wrap.dpapi !== undefined) {
        const back = dpapi === undefined ? { ok: false as const, reason: "DPAPI is not available here" } : await dpapi.unprotect(wrap.dpapi);
        if (!back.ok) {
            return { kind: "no-secret", reason: back.reason };
        }
        secret = back.value;
    }
    const key = openBox(helloWrapKey(signature, secret, wrap.challenge), wrap, helloAad(wrap.credential, wrap.publicKey));
    secret?.fill(0);
    return key === undefined ? { kind: "closed" } : { kind: "opened", key };
};

// Whether two vault keys are the same key, without a timing side channel to say how far they agree.
export const sameKey = (a: Buffer, b: Buffer): boolean => a.length === b.length && timingSafeEqual(a, b);

export const emptyOpenPart = (): OpenPart => ({ entries: [], backends: [], peers: [], revision: 0, copies: {}, pendingInbox: [], pendingSync: [] });

// The vault file, or undefined before setup. A file that does not parse is an error: setting up over it would destroy
// whatever it held.
export const readVaultFile = async (path: string): Promise<VaultFile | undefined> => {
    let raw: string;
    try {
        raw = await readFile(path, "utf8");
    } catch (error) {
        if (isMissing(error)) {
            return undefined;
        }
        throw error;
    }
    let json: unknown;
    try {
        json = JSON.parse(raw);
    } catch (error) {
        throw new VaultError(`${path} is not JSON: restore it from a backup, or move it aside to set up a new keyring.`, { cause: error });
    }
    const parsed = VaultFileSchema.safeParse(json);
    if (!parsed.success) {
        throw new VaultError(`${path} is not a vault this keyring reads: is it a newer version's? Restore it from a backup, or move it aside to set up a new keyring.`);
    }
    return parsed.data;
};

export const writeVaultFile = async (path: string, dir: string, file: VaultFile): Promise<void> => {
    await writeSecretFile(path, dir, `${JSON.stringify(VaultFileSchema.parse(file))}\n`);
};
