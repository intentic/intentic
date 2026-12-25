import { type DeviceKey, DeviceKeySchema, sessionProofHeader, sessionProofMessage } from "@intentic/sandbox-contract/policy/session-proof";
import { accountDatabase } from "../../app/storage/accountDatabases";
import { DEVICE_KEY_DATABASE, onAccountCleared } from "../../app/storage/browserStorage";

/* THIS BROWSER'S KEY FOR EACH SANDBOX (2026-12-25). A daemon session is bound to it (sandbox-contract
policy/session-proof.ts), so the token in this browser's storage is worth nothing anywhere else. The private half is a
WebCrypto key made so that no script can read it out, kept in the account's own IndexedDB database, one per sandbox: a
sandbox is shown a key no other sandbox has seen.

Two browsers get less. WebKitGTK, which draws the desktop app's windows on Linux, cannot keep such a key in a database, so
there its number is kept instead, and signs as an unreadable key once loaded. A page opened over plain http on the local
network has no WebCrypto at all, and signs with a library. In both a script on the page could read the key; a token
alone is still nothing. With no database either, there is no key, and the session is a plain one. */

interface Kept {
    readonly key: DeviceKey;
    readonly secret: CryptoKey | { readonly d: string };
}

export interface DeviceSigner {
    readonly key: DeviceKey;
    /** The header that proves `token` is used by its own device, for one request, dated `at`. */
    readonly proof: (token: string, at: number) => Promise<string>;
}

const STORE = `keys`;
const CURVE = { name: `ECDSA`, namedCurve: `P-256` } as const;
const SIGNING = { name: `ECDSA`, hash: `SHA-256` } as const;

const base64Url = (bytes: Uint8Array): string =>
    btoa(String.fromCodePoint(...bytes))
        .replaceAll(`+`, `-`)
        .replaceAll(`/`, `_`)
        .replaceAll(`=`, ``);

// Undefined in a page that is not a secure one, whatever the types say.
const webCrypto = (): SubtleCrypto | undefined => (globalThis.crypto as { readonly subtle?: SubtleCrypto } | undefined)?.subtle;

const open = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
        const request = globalThis.indexedDB.open(accountDatabase(DEVICE_KEY_DATABASE), 1);
        request.onupgradeneeded = () => void request.result.createObjectStore(STORE);
        request.onsuccess = () => {
            // Lets a sign-out in another tab delete it.
            request.result.onversionchange = () => request.result.close();
            resolve(request.result);
        };
        request.addEventListener(`error`, () => reject(request.error ?? new Error(`the device key database did not open`)));
    });

// One transaction on the store, its result once it is on disk.
const within = async <T>(
    mode: IDBTransactionMode,
    act: (store: IDBObjectStore, answer: (value: T) => void, fail: (why: unknown) => void) => void,
): Promise<T | undefined> => {
    const database = await open();
    try {
        return await new Promise<T | undefined>((resolve, reject) => {
            let result: T | undefined;
            const transaction = database.transaction(STORE, mode);
            transaction.addEventListener(`complete`, () => resolve(result));
            transaction.addEventListener(`error`, () => reject(transaction.error ?? new Error(`the device key was not kept`)));
            transaction.addEventListener(`abort`, () => reject(transaction.error ?? new Error(`the device key was not kept`)));
            const answer = (value: T): void => {
                result = value;
            };
            act(transaction.objectStore(STORE), answer, reject);
        });
    } finally {
        database.close();
    }
};

const read = (sandboxId: string): Promise<Kept | undefined> =>
    within<Kept | undefined>(`readonly`, (store, answer) => {
        const request = store.get(sandboxId) as IDBRequest<Kept | undefined>;
        request.addEventListener(`success`, () => answer(request.result));
    });

// Keeps `made` unless another tab was first, and answers whichever is kept: both tabs sign with one key.
const keep = (sandboxId: string, made: Kept): Promise<Kept | undefined> =>
    within<Kept>(`readwrite`, (store, answer, fail) => {
        const request = store.get(sandboxId) as IDBRequest<Kept | undefined>;
        request.addEventListener(`success`, () => {
            try {
                if (request.result === undefined) {
                    store.put(made, sandboxId);
                }
                answer(request.result ?? made);
            } catch (error) {
                fail(error);
            }
        });
    });

const make = async (extractable: boolean): Promise<Kept> => {
    const subtle = webCrypto();
    if (subtle === undefined) {
        const { newSoftwareDeviceKey } = await import("@intentic/sandbox-contract/policy/software-device-key");
        const { key, d } = newSoftwareDeviceKey();
        return { key, secret: { d } };
    }
    const pair = await subtle.generateKey(CURVE, extractable, [`sign`, `verify`]);
    const key = DeviceKeySchema.parse(await subtle.exportKey(`jwk`, pair.publicKey));
    if (!extractable) {
        return { key, secret: pair.privateKey };
    }
    const { d } = await subtle.exportKey(`jwk`, pair.privateKey);
    return { key, secret: { d: d ?? `` } };
};

const makeAndKeep = async (sandboxId: string): Promise<Kept | undefined> => {
    try {
        return await keep(sandboxId, await make(false));
    } catch {
        // allow(silent-catch): a browser that cannot store an unreadable key throws here, and stores its number instead
        return await keep(sandboxId, await make(true));
    }
};

const signingWith = async ({ key, secret }: Kept): Promise<(message: string) => Promise<string>> => {
    const subtle = webCrypto();
    if (subtle === undefined) {
        if (!(`d` in secret)) {
            throw new Error(`this page cannot use the key it holds`);
        }
        const { signWithSoftwareKey } = await import("@intentic/sandbox-contract/policy/software-device-key");
        return async (message) => signWithSoftwareKey(secret.d, message);
    }
    const signing = `d` in secret ? await subtle.importKey(`jwk`, { ...key, d: secret.d }, CURVE, false, [`sign`]) : secret;
    return async (message) => base64Url(new Uint8Array(await subtle.sign(SIGNING, signing, new TextEncoder().encode(message))));
};

const signerOf = async (kept: Kept): Promise<DeviceSigner> => {
    const sign = await signingWith(kept);
    return {
        key: kept.key,
        proof: async (token, at) => {
            const nonce = base64Url(crypto.getRandomValues(new Uint8Array(16)));
            return sessionProofHeader({ at, nonce, signature: await sign(sessionProofMessage(token, at, nonce)) });
        },
    };
};

// The signers this page has loaded, so a call's proof costs a signature and no read of the disk.
// allow(module-state): per sandbox id, for as long as the account is signed in
const loaded = new Map<string, Promise<DeviceSigner | undefined>>();
onAccountCleared(() => loaded.clear());

// None in a page of no origin, and in a suite.
const hasDatabase = (): boolean => (globalThis as { readonly indexedDB?: IDBFactory }).indexedDB !== undefined;

const load = (sandboxId: string, find: () => Promise<Kept | undefined>): Promise<DeviceSigner | undefined> => {
    if (!hasDatabase()) {
        return Promise.resolve(undefined);
    }
    const loading = (async () => {
        try {
            const kept = await find();
            return kept === undefined ? undefined : await signerOf(kept);
        } catch (error) {
            console.warn(`[session] this browser keeps no key for the sandbox:`, error);
            return undefined;
        }
    })();
    loaded.set(sandboxId, loading);
    // Nothing found is not remembered: the next asker looks again, or makes one.
    void loading.then((signer) => {
        if (signer === undefined && loaded.get(sandboxId) === loading) {
            loaded.delete(sandboxId);
        }
    });
    return loading;
};

/** The key this browser holds for `sandboxId`; undefined where it holds none. */
export const heldDeviceSigner = (sandboxId: string): Promise<DeviceSigner | undefined> =>
    loaded.get(sandboxId) ?? load(sandboxId, () => read(sandboxId));

/** The key this browser holds for `sandboxId`, made now if it has none; undefined where it can keep none. */
export const deviceSignerFor = async (sandboxId: string): Promise<DeviceSigner | undefined> =>
    // Asked twice at once, the second takes the key the first is making.
    (await heldDeviceSigner(sandboxId)) ?? loaded.get(sandboxId) ?? load(sandboxId, () => makeAndKeep(sandboxId));
