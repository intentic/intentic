import { createCipheriv, generateKeyPairSync, hkdfSync, type KeyObject, randomBytes, sign as rsaSign } from "node:crypto";
import type { KeyringGrant, KeyringGrantTarget, KeyringSandboxKeys } from "@intentic/sandbox-contract/schemas/keyring";
import { grantNonce, type KeyringKeyPair, type SealRecipient, newSealKeyPair, newSignKeyPair, signGrant, pqPublicKey, signPqPublicKey } from "@intentic/sandbox-contract/keyring-seal";
import { noAudit, type AuditRecord } from "./audit.js";
import { BackendReader } from "./backends.js";
import { type ChoiceNotice, type Consent, type ConsentRequest, type HelloDriver, helloConsent, type ValueAnswer, type ValueNotice } from "./consent/consent.js";
import { Keyring, type KeyringDeps } from "./core.js";
import type { Dpapi } from "./dpapi.js";
import type { KeysFile } from "./keys.js";
import type { EntryRules } from "./protocol.js";
import type { Runner } from "./run.js";
import type { StandingUnlock } from "./service/standing.js";
import type { Focus } from "./policy.js";
import type { Place, Seen, Typist } from "./typing/typist.js";
import type { HelloV1Wrap, VaultFile } from "./vault.js";

// Fakes for driving a Keyring in a test: a person who answers as told, a focused window that is whatever the test says,
// a sandbox with its own keys that signs grants, and files kept in memory.

export const TEST_PASSPHRASE = "correct horse battery staple";
// scrypt at its floor, so a test's unlock takes milliseconds instead of half a second.
export const TEST_SCRYPT = { N: 2 ** 10, r: 8, p: 1 } as const;

// "away": nobody answers, as a prompt that stays open past its time would end.
export type Reply = "yes" | "no" | "away";

export interface FakePerson {
    readonly consent: Consent;
    readonly asked: ConsentRequest[];
    // Queued answers, first one first; when empty the person says yes.
    readonly replies: Reply[];
    // Queued picks in the choice dialog (an agent's need); when empty, the first choice offered.
    readonly choices: string[];
    // Queued answers of the type-once box; when empty, the box is closed.
    readonly typed: ValueAnswer[];
    readonly boxes: ValueNotice[];
    readonly dialogs: ChoiceNotice[];
}

export const fakePerson = (passphrase: string = TEST_PASSPHRASE): FakePerson => {
    const asked: ConsentRequest[] = [];
    const replies: Reply[] = [];
    const choices: string[] = [];
    const typed: ValueAnswer[] = [];
    const boxes: ValueNotice[] = [];
    const dialogs: ChoiceNotice[] = [];
    return {
        asked,
        replies,
        choices,
        typed,
        boxes,
        dialogs,
        consent: {
            hello: undefined,
            choose: (notice) => {
                dialogs.push(notice);
                return Promise.resolve({ kind: "chosen", id: choices.shift() ?? notice.choices[0]?.id ?? "" });
            },
            askValue: (notice) => {
                boxes.push(notice);
                return Promise.resolve(typed.shift() ?? { kind: "cancelled" });
            },
            ask: async (request) => {
                asked.push(request);
                const reply = replies.shift() ?? "yes";
                if (reply === "away") {
                    return { ok: false, code: "busy", reason: "Nobody answered at the computer." };
                }
                if (reply === "no") {
                    return { ok: false, code: "declined", reason: "The person at the computer said no." };
                }
                if (!request.unlock) {
                    return { ok: true, vaultKey: undefined, how: "verified" };
                }
                const vaultKey = await request.opener?.withPassphrase(passphrase);
                return vaultKey === undefined ? { ok: false, code: "declined", reason: "wrong passphrase" } : { ok: true, vaultKey, how: "passphrase" };
            },
        },
    };
};

export interface FakeWindow {
    readonly typist: Typist;
    focus: Focus;
    handle: string;
    // What was typed, and where.
    readonly typed: { readonly value: string; readonly program: string }[];
    // What Copy put on the clipboard, and for how long.
    readonly copied: { readonly value: string; readonly clearAfterSeconds: number }[];
}

export const fakeWindow = (focus: Focus = { program: "FortiClient.exe", path: "C:\\Program Files\\Fortinet\\FortiClient.exe", field: "password" }): FakeWindow => {
    const window: FakeWindow = {
        focus,
        handle: "hwnd-1",
        typed: [],
        copied: [],
        typist: {
            clipboard: {
                copy: (value: string, clearAfterSeconds: number) => {
                    window.copied.push({ value, clearAfterSeconds });
                    return Promise.resolve({ ok: true });
                },
            },
            inspect: (_place: Place) => Promise.resolve({ ok: true, seen: { focus: window.focus, handle: window.handle } }),
            type: (_place: Place, seen: Seen, value: string) => {
                window.typed.push({ value, program: seen.focus.program });
                return Promise.resolve({ ok: true });
            },
        },
    };
    return window;
};

export interface FakeSandbox {
    readonly url: string;
    readonly sign: KeyringKeyPair;
    readonly seal: KeyringKeyPair;
    readonly grant: (secret: string, target: KeyringGrantTarget, over?: Partial<KeyringGrant>) => { readonly signed: ReturnType<typeof signGrant>; readonly grant: KeyringGrant };
    // Whether GET /keyring/keys shows its seal key's post-quantum half, as a sandbox from 2026-12-01 on does.
    showsPq: boolean;
    // Whether it shows its signing key's post-quantum half (`signPq`) there, and whether its grants carry an hsig/1
    // signature (`sigPq`), as a sandbox from 2026-12-01 on does for a keyring that lists hsig/1 in `grantSigs`.
    showsSignPq: boolean;
    signsPq: boolean;
}

export const fakeSandbox = (url = "https://a1b2c3d4e5f6.intentic.dev", now: () => number = Date.now): FakeSandbox => {
    const sign = newSignKeyPair();
    const seal = newSealKeyPair();
    const sandbox: FakeSandbox = {
        url,
        sign,
        seal,
        showsPq: false,
        showsSignPq: false,
        signsPq: false,
        grant: (secret, target, over = {}) => {
            const issuedAt = now();
            const grant: KeyringGrant = { v: 1, sandbox: url, secret, target, purpose: "agent", detail: "a test use", nonce: grantNonce(), issuedAt, expiresAt: issuedAt + 60_000, ...over };
            return { signed: signGrant(sign, grant, sandbox.signsPq), grant };
        },
    };
    return sandbox;
};

// An unlock kept across restarts (standing.ts), held in memory: `kept` is what the service would find after a restart.
export interface MemoryStanding extends StandingUnlock {
    kept: { key: Buffer; until: number } | undefined;
}

const memoryStanding = (): MemoryStanding => {
    const standing: MemoryStanding = {
        kept: undefined,
        save: (vaultKey, until) => {
            standing.kept = { key: Buffer.from(vaultKey), until };
            return Promise.resolve(true);
        },
        load: (now) => {
            const kept = standing.kept;
            return Promise.resolve(kept === undefined || kept.until <= now ? undefined : { key: Buffer.from(kept.key), until: kept.until });
        },
        clear: () => {
            standing.kept = undefined;
            return Promise.resolve();
        },
    };
    return standing;
};

export interface Harness {
    // The service as it runs now; `restart` replaces it with a fresh one over the same files, as a restart does.
    keyring: Keyring;
    readonly restart: () => Keyring;
    readonly standing: MemoryStanding;
    readonly person: FakePerson;
    readonly window: FakeWindow;
    readonly files: { vault: VaultFile | undefined; keys: KeysFile | undefined };
    readonly audit: AuditRecord[];
    readonly clock: { now: number };
    // What the keyring said in the service's log.
    readonly logged: string[];
}

// With `hello`, the person is asked as the Windows service asks: Windows Hello first, the passphrase where it cannot
// answer (consent.ts helloConsent). `dpapi`: the Hello wrap's DPAPI (dpapi.testing.ts); absent, as off Windows.
export const keyringHarness = (sandboxes: readonly FakeSandbox[], runner?: Runner, hello?: HelloDriver, dpapi?: Dpapi): Harness => {
    const person = fakePerson();
    const window = fakeWindow();
    const files: Harness["files"] = { vault: undefined, keys: undefined };
    const audit: AuditRecord[] = [];
    const logged: string[] = [];
    const clock = { now: Date.now() };
    const standing = memoryStanding();
    const deps: KeyringDeps = {
        vault: {
            read: () => Promise.resolve(files.vault),
            write: (file) => {
                files.vault = structuredClone(file);
                return Promise.resolve();
            },
        },
        keys: {
            read: () => {
                files.keys ??= { v: 1, seal: newSealKeyPair(), sandboxes: {} };
                return Promise.resolve(structuredClone(files.keys));
            },
            write: (keys) => {
                files.keys = structuredClone(keys);
                return Promise.resolve();
            },
        },
        consent: hello === undefined ? person.consent : helloConsent(hello, person.consent),
        typist: window.typist,
        backends: new BackendReader(runner ?? (() => Promise.reject(new Error("no password manager in this test")))),
        fetchKeys: (url) => {
            const sandbox = sandboxes.find((candidate) => candidate.url === url);
            if (sandbox === undefined) {
                return Promise.reject(new Error("no such sandbox"));
            }
            const sealPq = pqPublicKey(sandbox.seal);
            const signPq = signPqPublicKey(sandbox.sign);
            const keys: KeyringSandboxKeys = { sign: sandbox.sign.publicKey, seal: sandbox.seal.publicKey };
            if (sandbox.showsPq && sealPq !== undefined) {
                keys.sealPq = sealPq;
            }
            if (sandbox.showsSignPq && signPq !== undefined) {
                keys.signPq = signPq;
            }
            return Promise.resolve(keys);
        },
        audit: (record) => {
            audit.push(record);
            return noAudit(record);
        },
        now: () => clock.now,
        sleep: () => Promise.resolve(),
        version: "0.0.0-test",
        helloCredential: "intentic-keyring-test",
        scrypt: TEST_SCRYPT,
        dpapi,
        log: (message) => logged.push(message),
        standing,
    };
    const harness: Harness = {
        keyring: new Keyring(deps),
        restart: () => {
            harness.keyring = new Keyring(deps);
            return harness.keyring;
        },
        standing,
        person,
        window,
        files,
        audit,
        clock,
        logged,
    };
    return harness;
};

export const stateOf = async (h: Harness) => {
    const answer = await h.keyring.handle({ op: "state" });
    if (!answer.ok || !("state" in answer)) {
        throw new Error("no state");
    }
    return answer.state;
};

// The inbox key as a sender on this computer reads it from `state`: with its post-quantum half, so a box to it is hybrid.
export const inboxKey = async (h: Harness): Promise<SealRecipient> => {
    const { keys } = await stateOf(h);
    if (keys === undefined) {
        throw new Error("no inbox key");
    }
    return { key: keys.inbox, pq: keys.inboxPq };
};

// A keyring set up and unlocked, nobody asked yet.
export const setUpHarness = async (sandboxes: readonly FakeSandbox[] = []): Promise<Harness> => {
    const h = keyringHarness(sandboxes);
    const answer = await h.keyring.handle({ op: "setup", passphrase: TEST_PASSPHRASE, hello: false });
    if (!answer.ok) {
        throw new Error(answer.refusal);
    }
    h.person.asked.length = 0;
    return h;
};

export const passwordRules = (over: Partial<EntryRules> = {}): EntryRules => ({
    kind: "password",
    programs: ["FortiClient.exe"],
    packages: [],
    hosts: [],
    anyField: false,
    askpass: [],
    askpassRememberMinutes: 0,
    ...over,
});

// The RSA-2048 key a fake Hello signs with: one for every fake in a run, since making one takes a moment.
let helloKeys: { readonly privateKey: KeyObject; readonly publicKey: KeyObject } | undefined;
// allow(crypto-primitives): Windows Hello signs with RSA-2048 PKCS#1 v1.5, outside our control (cryptography.md rule 7)
export const helloTestKeys = (): { readonly privateKey: KeyObject; readonly publicKey: KeyObject } => (helloKeys ??= generateKeyPairSync("rsa", { modulusLength: 2048 }));

export interface FakeHello extends HelloDriver {
    readonly enrolled: string[];
    // Its public key as Hello hands it over (SubjectPublicKeyInfo, DER, base64): what a vault pins.
    readonly publicKey: string;
    // The signature it makes over `challenge`.
    readonly signatureOver: (challenge: string) => Buffer;
}

// Windows Hello as a TPM's key answers: RSASSA-PKCS1-v1_5 with SHA-256, deterministic, so the same challenge always
// gives the same signature. `keys`: another credential's (a Hello reset), where a test needs one.
export const fakeHello = (keys: { readonly privateKey: KeyObject; readonly publicKey: KeyObject } = helloTestKeys()): FakeHello => {
    const enrolled: string[] = [];
    const publicKey = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const signatureOver = (challenge: string): Buffer => rsaSign("sha256", Buffer.from(challenge, "base64url"), keys.privateKey);
    return {
        enrolled,
        publicKey,
        signatureOver,
        available: () => Promise.resolve(true),
        enrol: (credential, challenge) => {
            enrolled.push(credential);
            return Promise.resolve({ ok: true, value: { signature: signatureOver(challenge), publicKey } });
        },
        sign: (_credential, challenge) => Promise.resolve({ ok: true, value: signatureOver(challenge) }),
        verify: () => Promise.resolve({ ok: true, value: true }),
    };
};

// A `hello` wrap exactly as a keyring before 2026-12-01 wrote it, which vault.ts still reads: frozen here rather than
// derived from the reader, since what it stands for is files already written.
export const helloV1Wrap = (vaultKey: Buffer, enrolment: { readonly credential: string; readonly challenge: string; readonly signature: Buffer; readonly publicKey?: string }): HelloV1Wrap => {
    const wrapKey = Buffer.from(hkdfSync("sha256", enrolment.signature, Buffer.from(enrolment.challenge, "base64url"), Buffer.from("intentic-keyring/hello/v1", "utf8"), 32));
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", wrapKey, iv);
    cipher.setAAD(Buffer.from("intentic-keyring/wrap/v1/hello", "utf8"));
    const data = Buffer.concat([cipher.update(vaultKey), cipher.final()]);
    const wrap: HelloV1Wrap = { method: "hello", credential: enrolment.credential, challenge: enrolment.challenge, iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), data: data.toString("base64url") };
    return enrolment.publicKey === undefined ? wrap : { ...wrap, publicKey: enrolment.publicKey };
};
