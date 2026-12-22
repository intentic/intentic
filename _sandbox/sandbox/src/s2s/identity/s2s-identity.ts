import {
    canonicalJson,
    type ExtensionSignDomain,
    formatTxtRecord,
    generateKeySet,
    type RandomBytes,
    type S2sKeySet,
    type S2sKeySetV2,
    type SignDomain,
    s2sSign,
    signIdentity,
    type TxtAnswer,
    txtRecordName,
    vouchFor,
    vouchStands,
} from "@intentic/sandbox-contract/s2s";
import type { S2sAttestations, S2sClaims, S2sMe, S2sRecoveryMinted, S2sSandboxVouchV2, S2sSigV2, SandboxIdentityV2 } from "@intentic/sandbox-contract/schemas/s2s";
import type { JsonFile } from "../../store/json-file.js";
import { type AttestationRow, attestationChanges, idsOf, openIdentityAttestations, publishable } from "./identity-attestations.js";
import { type DomainExpected, type DomainRow, openIdentityDomains, verifiedFor } from "./identity-domains.js";
import { currentKeySetOf, type IdentityKeys, keySetOf, openIdentityKeys, type StoredKeySet, storedOf, succeeded } from "./identity-keys.js";
import { domainChanges, keyChanges } from "./identity-changes.js";

// THIS SANDBOX'S S2S IDENTITY: its key set, made on first need; its signed public document, signed again whenever a
// fact in it changes; its own domains and their TXT checks; rotation and recovery (identity-changes.ts). The one seam
// the contacts, messages and calls modules reach the keys through: they open and sign with it and never read the key
// file themselves.
//
// The sandbox is the identity, not the person (2026-11-27): a person has nowhere to keep a private key but a machine's
// keychain or the platform, and a sandbox does, so a person speaks as themselves through a sandbox of their own.
// Person-to-person keys were rejected.
//
// The move onto s2s/2 (2026-12-01) is automatic and happens once, on the first need after the update: a sandbox whose
// current key set is an s2s/1 one makes a fresh s2s/2 set, the s2s/1 set vouching for it (the vouch signed as s2s/1
// signs, so a contact that pinned the old key follows), retires the old set to `previous` where its seeds keep what was
// sealed to it, and tells its contacts as any rotation does. Asking a person first was rejected: nothing new may be
// signed under s2s/1, so a sandbox waiting for a yes could talk to nobody, and the key change is one its contacts
// accept unasked. Keeping s2s/1 beside it as a second protocol was rejected too: a downgrade both ends would have to
// refuse, for a fleet that updates as one release.

// Who this sandbox is, as the daemon's config says: its id, its name and its host.
export interface IdentitySelf {
    readonly sandbox: string;
    readonly name: string;
    readonly host: string;
}

// A key change the contacts are told of (`identity.rotated`): the key it replaced, the new document, and who vouched.
export interface S2sRotation {
    readonly previous: string | undefined;
    readonly document: SandboxIdentityV2;
    readonly by: "key" | "recovery";
}

// Why a change was not made, and the status its route answers.
export interface IdentityRefusal {
    readonly refused: string;
    readonly status: 400 | 404 | 409;
}

export const isIdentityRefusal = <T extends object>(value: T | IdentityRefusal): value is IdentityRefusal => "refused" in value;

export interface S2sIdentity {
    // The current key set, made on first need: always s2s/2.
    readonly current: () => Promise<S2sKeySetV2>;
    // This sandbox's own signed document, as GET /s2s/identity serves it.
    readonly document: () => Promise<SandboxIdentityV2>;
    // Every key set an envelope or a session may be sealed to: the current one first, then the kept previous ones (an
    // s2s/1 one among them, whose seeds open what was sealed to it).
    readonly openWith: () => Promise<readonly S2sKeySet[]>;
    // An s2s/2 signature under the current key set over the bytes, for what they are (protocol/s2s sign.ts SignDomain), or
    // (2026-11-28) for an extension's record (extension-sign.ts, the `/extension/identity/sign` door).
    readonly sign: (domain: SignDomain | ExtensionSignDomain, bytes: Uint8Array) => Promise<S2sSigV2>;
    // The Identity section's view.
    readonly me: () => Promise<S2sMe>;
    readonly claimDomain: (raw: string) => Promise<S2sMe | IdentityRefusal>;
    readonly removeDomain: (domain: string) => Promise<S2sMe | IdentityRefusal>;
    readonly checkDomain: (domain: string) => Promise<S2sMe | IdentityRefusal>;
    // Every claimed domain checked again: the daily pass.
    readonly checkDomains: () => Promise<void>;
    // Told after every claim, drop and check of a domain, which may move the document; answers the unsubscribe. What the
    // directory listing signs a new card on (directory-slice.ts).
    readonly onDomainsChanged: (listener: () => void) => () => void;
    // A new key set, vouched for by the current one, which is kept to open late arrivals.
    readonly rotate: () => Promise<S2sMe>;
    // A new recovery key, its secret answered this once and never kept.
    readonly mintRecovery: () => Promise<S2sRecoveryMinted>;
    // A new key set vouched for by the pasted recovery key: how a sandbox whose volume was lost gets its identity back.
    readonly recover: (secret: string) => Promise<S2sMe | IdentityRefusal>;
    // Told after every rotation or recovery, so the contacts module can send `identity.rotated`. Answers the unsubscribe.
    readonly onRotated: (listener: (rotation: S2sRotation) => void) => () => void;
    // What other sandboxes vouched for and a person here added (identity-attestations.ts), each checked against the document.
    readonly attestations: () => Promise<S2sAttestations>;
    // One a contact sent, added once it verifies against this document; one per issuer, at most S2S_ATTESTATIONS_KEPT_MAX.
    readonly addAttestation: (
        attestation: AttestationRow["attestation"],
        from: { readonly contact?: string | undefined; readonly message?: string | undefined },
    ) => Promise<S2sAttestations | IdentityRefusal>;
    readonly removeAttestation: (id: string) => Promise<S2sAttestations | IdentityRefusal>;
    // A vouch for another sandbox under its key, signed now by the current key set; refused for claims or dates past the bounds.
    readonly issueVouch: (
        subject: { readonly sandbox: string; readonly address: string; readonly fingerprint: string },
        claims: S2sClaims,
        validUntil: number,
    ) => Promise<S2sSandboxVouchV2 | IdentityRefusal>;
}

export interface IdentityDeps {
    readonly keysPath: string;
    readonly domainsPath: string;
    readonly attestationsPath: string;
    readonly self: () => IdentitySelf;
    // The owner's name for this sandbox, as the platform last gave it (system/presentation/), which the document carries
    // in place of the self's while there is one: what a contact and the directory show, rather than a container's name.
    readonly name?: () => Promise<string | undefined>;
    readonly resolveTxt: (name: string) => Promise<TxtAnswer>;
    readonly now: () => number;
    readonly random?: RandomBytes;
    readonly warn?: (message: string, error: Error) => void;
}

// What the changes are made on: the two files, the keys with a current set, and the document and view as they stand.
export interface IdentityCore {
    readonly deps: IdentityDeps;
    readonly keysFile: JsonFile<IdentityKeys>;
    readonly domainsFile: JsonFile<{ domains: DomainRow[] }>;
    readonly attestationsFile: JsonFile<{ attestations: AttestationRow[] }>;
    readonly keys: () => Promise<IdentityKeys & { readonly current: StoredKeySet }>;
    readonly document: () => Promise<SandboxIdentityV2>;
    readonly me: () => Promise<S2sMe>;
    // Tells the rotation listeners (S2sIdentity.onRotated) of a key change, and adds one.
    readonly tell: (rotation: S2sRotation) => void;
    readonly onRotated: (listener: (rotation: S2sRotation) => void) => () => void;
}

// What a domain's record must name for the key set stored as current: its key, or the key before it that vouched for it.
export const domainExpected = (current: StoredKeySet, host: string): DomainExpected => ({
    fingerprint: current.fingerprint,
    previous: current.prev?.by === "key" ? current.prev.fingerprint : undefined,
    host,
});

const domainView = (row: DomainRow, expected: DomainExpected): S2sMe["domains"][number] => {
    const { fingerprint, host } = expected;
    const view: S2sMe["domains"][number] = {
        domain: row.domain,
        verified: verifiedFor(row, expected),
        record: { name: txtRecordName(row.domain), value: formatTxtRecord({ fingerprint, host }) },
        claimedAt: row.claimedAt,
    };
    if (row.checkedAt !== undefined) {
        view.checkedAt = row.checkedAt;
    }
    if (row.problem !== undefined) {
        view.problem = row.problem;
    }
    return view;
};

// The keys as they must stand before anything is signed, and the s2s/1 fingerprint moved aside to get there, when one was.
interface Upgraded {
    readonly keys: IdentityKeys;
    readonly from?: string;
}

// A current s2s/2 set, made on first need, or made now in place of an s2s/1 one, which vouches for it and retires.
const upgraded = (stored: IdentityKeys, deps: Pick<IdentityDeps, "self" | "now" | "random">): Upgraded => {
    if (stored.current === undefined) {
        return { keys: { ...stored, current: storedOf(generateKeySet(deps.random), deps.now()) } };
    }
    const outgoing = keySetOf(stored.current);
    if (outgoing.v === 2) {
        return { keys: stored };
    }
    const at = deps.now();
    const next = generateKeySet(deps.random);
    const vouch = vouchFor(deps.self().sandbox, next, { by: "key", keySet: outgoing }, at);
    return { keys: succeeded(stored, storedOf(next, at, vouch), at), from: outgoing.fingerprint };
};

const rotationListeners = (deps: Pick<IdentityDeps, "warn">) => {
    const listeners = new Set<(rotation: S2sRotation) => void>();
    const tell = (rotation: S2sRotation): void => {
        for (const listener of listeners) {
            try {
                listener(rotation);
            } catch (error) {
                deps.warn?.("s2s identity: a rotation listener threw", error instanceof Error ? error : new Error(String(error)));
            }
        }
    };
    const onRotated = (listener: (rotation: S2sRotation) => void): (() => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    };
    return { tell, onRotated };
};

// The longest name an identity document carries (schemas/s2s-identity.ts).
const DOCUMENT_NAME_MAX = 120;

// Who this sandbox is as its document says it: the self, named by the owner's name when it has one. A name that cannot
// be read leaves the self's, so a broken copy never stops the sandbox from signing.
const namedSelf = async (deps: Pick<IdentityDeps, "self" | "name" | "warn">): Promise<IdentitySelf> => {
    const self = deps.self();
    const named = await (deps.name?.() ?? Promise.resolve(undefined)).catch((error: unknown) => {
        deps.warn?.("s2s identity: the sandbox's name could not be read", error instanceof Error ? error : new Error(String(error)));
        return undefined;
    });
    const name = named?.trim().slice(0, DOCUMENT_NAME_MAX).trim();
    return name === undefined || name === "" ? self : { ...self, name };
};

// The vouch for the current key, as this sandbox is named now. A vouch signs the sandbox's id, and a document carrying one
// that does not stand verifies for nobody, so a sandbox given another id (linked to an account again) has the key before
// this one, which it keeps, vouch again. A recovery key's vouch cannot be made again here and is left out.
const standingVouch = (stored: IdentityKeys & { readonly current: StoredKeySet }, sandbox: string): StoredKeySet["prev"] => {
    const { prev, fingerprint } = stored.current;
    if (prev === undefined || vouchStands(sandbox, fingerprint, prev)) {
        return prev;
    }
    const before = prev.by === "key" ? stored.previous.find((held) => held.fingerprint === prev.fingerprint) : undefined;
    return before === undefined ? undefined : vouchFor(sandbox, currentKeySetOf(stored.current), { by: "key", keySet: keySetOf(before) }, prev.at);
};

const createCore = (deps: IdentityDeps): IdentityCore => {
    const keysFile = openIdentityKeys(deps.keysPath);
    const domainsFile = openIdentityDomains(deps.domainsPath);
    const attestationsFile = openIdentityAttestations(deps.attestationsPath);
    const { tell, onRotated } = rotationListeners(deps);
    let signed: { readonly key: string; readonly document: SandboxIdentityV2 } | undefined;
    let vouched: { readonly key: string; readonly prev: StoredKeySet["prev"] } | undefined;

    // The keys with a current s2s/2 set, made (or moved onto s2s/2) under the file's own lock so two first needs make one.
    // The contacts hear of a move as of any rotation, once the new document is signed.
    const keys = async (): Promise<IdentityKeys & { readonly current: StoredKeySet }> => {
        let movedFrom: string | undefined;
        const read = await keysFile.update((stored) => {
            const next = upgraded(stored, deps);
            movedFrom = next.from;
            return next.keys;
        });
        const { current } = read;
        if (current === undefined) {
            throw new Error("sandbox-identity.json: no current key set after making one");
        }
        if (movedFrom !== undefined) {
            tell({ previous: movedFrom, document: await document(), by: "key" });
        }
        return { ...read, current };
    };

    // Signed again only when a fact it carries changed, so its issuedAt says when it last did.
    const document = async (): Promise<SandboxIdentityV2> => {
        const stored = await keys();
        const current = currentKeySetOf(stored.current);
        const self = await namedSelf(deps);
        const standing = `${self.sandbox}\u0000${current.fingerprint}`;
        if (vouched?.key !== standing) {
            vouched = { key: standing, prev: standingVouch(stored, self.sandbox) };
        }
        const { prev } = vouched;
        const expected = domainExpected(stored.current, self.host);
        const domains = (await domainsFile.read()).domains.filter((row) => verifiedFor(row, expected)).map((row) => row.domain);
        // Those that hold as of now: one that lapsed since the last signing changes the key, so the document is signed again.
        const attestations = publishable((await attestationsFile.read()).attestations, { sandbox: self.sandbox, fingerprint: current.fingerprint, prev }, deps.now());
        const facts = { ...self, domains, recovery: stored.recovery?.fingerprint, attestations };
        const key = canonicalJson({
            ...facts,
            recovery: facts.recovery ?? null,
            attestations: idsOf(attestations),
            fingerprint: current.fingerprint,
            prev: prev?.sig ?? null,
        });
        if (signed?.key !== key) {
            signed = { key, document: signIdentity({ ...facts, issuedAt: deps.now() }, current, prev) };
        }
        return signed.document;
    };

    const me = async (): Promise<S2sMe> => {
        const doc = await document();
        const stored = await keys();
        const expected = domainExpected(stored.current, doc.host);
        return {
            document: doc,
            domains: (await domainsFile.read()).domains.map((row) => domainView(row, expected)),
            recovery: stored.recovery !== undefined,
            previousKeys: stored.previous.length,
        };
    };

    return { deps, keysFile, domainsFile, attestationsFile, keys, document, me, tell, onRotated };
};

// The domain changes, each telling the listeners once it is written, whatever it answered.
const toldDomainChanges = (changes: ReturnType<typeof domainChanges>): ReturnType<typeof domainChanges> & Pick<S2sIdentity, "onDomainsChanged"> => {
    const listeners = new Set<() => void>();
    const told =
        <A extends unknown[], R>(change: (...args: A) => Promise<R>) =>
        async (...args: A): Promise<R> => {
            try {
                return await change(...args);
            } finally {
                for (const listener of listeners) {
                    listener();
                }
            }
        };
    return {
        claimDomain: told(changes.claimDomain),
        removeDomain: told(changes.removeDomain),
        checkDomain: told(changes.checkDomain),
        checkDomains: told(changes.checkDomains),
        onDomainsChanged: (listener) => {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
    };
};

export const createS2sIdentity = (deps: IdentityDeps): S2sIdentity => {
    const core = createCore(deps);
    const current = async (): Promise<S2sKeySetV2> => currentKeySetOf((await core.keys()).current);
    return {
        current,
        document: core.document,
        openWith: async () => {
            const stored = await core.keys();
            return [keySetOf(stored.current), ...stored.previous.map(keySetOf)];
        },
        sign: async (domain, bytes) => s2sSign(domain, bytes, await current()),
        me: core.me,
        ...toldDomainChanges(domainChanges(core)),
        ...keyChanges(core),
        ...attestationChanges(core),
    };
};
