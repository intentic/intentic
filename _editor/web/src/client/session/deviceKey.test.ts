import { freshImport, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { type DeviceKey, readSessionProof, sessionProofMessage } from "@intentic/sandbox-contract/policy/session-proof";
import { fakeIndexedDb } from "../../testing/fakeIndexedDb";

// This browser's key for a sandbox: made once, kept where no script reads it, and good for a proof the sandbox can check.

const load = (): Promise<typeof import("./deviceKey")> => freshImport("./deviceKey", import.meta.url);

const verifies = async (key: DeviceKey, token: string, header: string): Promise<boolean> => {
    const proof = readSessionProof(header);
    if (proof === undefined) {
        return false;
    }
    const known = await crypto.subtle.importKey(`jwk`, { ...key }, { name: `ECDSA`, namedCurve: `P-256` }, false, [`verify`]);
    const signature = Uint8Array.from(Buffer.from(proof.signature, `base64url`));
    return crypto.subtle.verify(
        { name: `ECDSA`, hash: `SHA-256` },
        known,
        signature,
        new TextEncoder().encode(sessionProofMessage(token, proof.at, proof.nonce)),
    );
};

const keptIn = (
    databases: ReturnType<typeof fakeIndexedDb>[`databases`],
): readonly { readonly key: DeviceKey; readonly secret: CryptoKey | { readonly d: string } }[] =>
    [...databases.values()].flatMap((stores) => [...stores.values()].flatMap((entries) => [...entries.values()])) as never;

afterEach(() => unstubAllGlobals());

it(`makes one key per sandbox, keeps it unreadable, and signs with it again after a reload`, async () => {
    const { databases, indexedDB } = fakeIndexedDb();
    stubGlobal(`indexedDB`, indexedDB);
    const first = await load();
    expect(await first.heldDeviceSigner(`sb-1`)).toBeUndefined();
    const [one, same, other] = await Promise.all([first.deviceSignerFor(`sb-1`), first.deviceSignerFor(`sb-1`), first.deviceSignerFor(`sb-2`)]);
    expect(same?.key).toEqual(one!.key);
    expect(other?.key).not.toEqual(one!.key);
    for (const { secret } of keptIn(databases)) {
        expect(secret).toBeInstanceOf(CryptoKey);
        expect((secret as CryptoKey).extractable).toBe(false);
    }
    const reloaded = await (await load()).heldDeviceSigner(`sb-1`);
    expect(reloaded?.key).toEqual(one!.key);
    expect(await verifies(one!.key, `token`, await reloaded!.proof(`token`, 1_700_000_000_000))).toBe(true);
    expect(await verifies(one!.key, `another`, await reloaded!.proof(`token`, 1_700_000_000_000))).toBe(false);
});

it(`keeps the key's number where the browser cannot store an unreadable key`, async () => {
    const { databases, indexedDB } = fakeIndexedDb((value) => (value as { secret: object }).secret instanceof CryptoKey);
    stubGlobal(`indexedDB`, indexedDB);
    const signer = await (await load()).deviceSignerFor(`sb-1`);
    expect(keptIn(databases)).toEqual([{ key: signer!.key, secret: { d: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) } }]);
    const reloaded = await (await load()).heldDeviceSigner(`sb-1`);
    expect(await verifies(signer!.key, `token`, await reloaded!.proof(`token`, 1_700_000_000_000))).toBe(true);
});

it(`signs with a library on a page that has no WebCrypto`, async () => {
    const { indexedDB } = fakeIndexedDb();
    stubGlobal(`indexedDB`, indexedDB);
    const secure = globalThis.crypto;
    stubGlobal(`crypto`, { getRandomValues: secure.getRandomValues.bind(secure) });
    const signer = await (await load()).deviceSignerFor(`sb-1`);
    const header = await signer!.proof(`token`, 1_700_000_000_000);
    unstubAllGlobals();
    expect(await verifies(signer!.key, `token`, header)).toBe(true);
});

it(`has no key where the browser keeps no database`, async () => {
    expect(await (await load()).deviceSignerFor(`sb-1`)).toBeUndefined();
});
