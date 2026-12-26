import { randomBytes } from "node:crypto";
import {
    canonicalBytes,
    extensionSignDomain,
    generateKeySet,
    hybridSign,
    keySetFromSeeds,
    type S2sKeySetV1,
    secretKeysOf,
    signExtensionPayload,
    signIdentity,
    toBase64Url,
    vouchFor,
} from "@intentic/sandbox-contract/s2s";
import { checkpointBody, originOf } from "./checkpoint.js";
import { CHECKPOINT_PURPOSE, type Entry, ENTRY_PURPOSE, entryLeaf, EntrySchema, EXTENSION_ID, type SignedEntry } from "./entry.js";
import { rootOf } from "@intentic/network-protocol";
import { verifyCheckpoint, verifyEntry } from "./verify.js";

/* A LOG THAT OUTLIVED THE MOVE ONTO S2S/2 (2026-12-01): entries signed before it carry an s2s/1 signature under the
   sandbox's old key, which its s2s/2 document's `prev` still names, so a reader verifies the whole log, old entries and
   new, against the one document it fetched. */

const HOST = `sandbox-a.sbx.test`;
// An s2s/1 key set as a sandbox held one before the move: four seeds (this build makes none of its own).
const keySetV1 = (): S2sKeySetV1 =>
    keySetFromSeeds({ ed25519: toBase64Url(randomBytes(32)), mldsa65: toBase64Url(randomBytes(32)), x25519: toBase64Url(randomBytes(32)), mlkem768: toBase64Url(randomBytes(64)) });
const old = keySetV1();
const current = generateKeySet();
const identity = signIdentity(
    { sandbox: `a`, name: `Sandbox a`, host: HOST, domains: [], issuedAt: Date.parse(`2026-12-01T00:00:00Z`) },
    current,
    vouchFor(`a`, current, { by: `key`, keySet: old }, Date.parse(`2026-12-01T00:00:00Z`)),
);

const entryAt = (seq: number): Entry => ({
    v: 1,
    seq,
    publishedAt: `2026-11-30T12:00:0${seq}.000Z`,
    record: {
        "@context": `https://schema.org`,
        "@type": `SocialMediaPosting`,
        headline: `post ${seq}`,
        text: `post ${seq}`,
        sdPublisher: { "@type": `SoftwareApplication`, name: EXTENSION_ID },
        isBasedOn: [originOf(HOST)],
        keywords: [],
        image: [],
    },
});

// Entry 0 as the sandbox signed it under s2s/1; entry 1 under s2s/2.
const before: SignedEntry = {
    entry: entryAt(0),
    sig: hybridSign(extensionSignDomain(EXTENSION_ID, ENTRY_PURPOSE), canonicalBytes(entryAt(0)), secretKeysOf(old.secret)),
    fingerprint: old.fingerprint,
};
const after: SignedEntry = { entry: entryAt(1), sig: signExtensionPayload(EXTENSION_ID, ENTRY_PURPOSE, entryAt(1), current), fingerprint: current.fingerprint };

const checkpointOver = (entries: readonly SignedEntry[]) => {
    const body = checkpointBody({ origin: originOf(HOST), size: entries.length, root: rootOf(entries.map(entryLeaf)), publishedAt: `2026-12-01T00:00:01.000Z` });
    return { body, sig: signExtensionPayload(EXTENSION_ID, CHECKPOINT_PURPOSE, { body }, current), fingerprint: current.fingerprint };
};

describe(`a log signed across the move onto s2s/2`, () => {
    it(`verifies the s2s/1 entry under the key the document's prev names, the s2s/2 one and the checkpoint under its own`, async () => {
        for (const [seq, signed] of [before, after].entries()) {
            expect(await verifyEntry(identity, { seq, signed })).toEqual({ ok: true, value: { leaf: entryLeaf(signed), cosigned: false } });
        }
        const checkpoint = checkpointOver([before, after]);
        expect(verifyCheckpoint(identity, checkpoint)).toMatchObject({ ok: true, value: { size: 2 } });
        expect(verifyCheckpoint(identity, { ...checkpoint, body: checkpoint.body.replace(`\n2\n`, `\n3\n`) })).toEqual({
            ok: false,
            reason: `the checkpoint's signature does not verify`,
        });
    });

    it(`refuses an s2s/1 entry changed after signing, or claiming a key the document does not vouch for`, async () => {
        expect(await verifyEntry(identity, { seq: 0, signed: { ...before, entry: { ...before.entry, publishedAt: `2026-11-30T12:00:09.000Z` } } })).toEqual({
            ok: false,
            reason: `entry 0's signature does not verify`,
        });
        const stranger = keySetV1();
        expect(await verifyEntry(identity, { seq: 0, signed: { ...before, fingerprint: stranger.fingerprint } })).toEqual({ ok: false, reason: `entry 0's signature does not verify` });
        // An s2s/1 signature named as the s2s/2 key's is no signature of it.
        expect(await verifyEntry(identity, { seq: 0, signed: { ...before, fingerprint: current.fingerprint } })).toEqual({ ok: false, reason: `entry 0's signature does not verify` });
    });
});

// A stored entry is parsed again whenever it is served (server/log-store.ts), and its signature and leaf are over its
// JSON: a record field the schema defaults would add a key the signer never signed. 2026-12-01: `associatedMedia` came in
// optional, not defaulted, for this reason.
test(`an entry signed before the record gained its media fields parses back to exactly what was signed`, () => {
    const entry = entryAt(0);
    expect(Object.keys(EntrySchema.parse(JSON.parse(JSON.stringify(entry))).record ?? {}).toSorted()).toEqual(Object.keys(entry.record ?? {}).toSorted());
});
