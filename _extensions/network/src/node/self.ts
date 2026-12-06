import type { IdentityReach } from "@intentic/extension-api";
import {
    ancestryOf,
    authorIdOf,
    checkKeySet,
    fail,
    handoverStatement,
    type HandoverBody,
    inceptionStatement,
    type KeySet,
    type KeySetState,
    type KeyStatement,
    keyIdOf,
    keyInForce,
    keysInForce,
    type PayloadSigner,
    pass,
    RecoveryFingerprintSchema,
    type Removal,
    signStatement,
    type Verdict,
    vouchFromDocument,
} from "@intentic/network-protocol";
import type { S2sSignature, SandboxIdentity, SandboxIdentityV2 } from "@intentic/sandbox-contract/schemas/s2s";
import { heldKeySet, mergeKeySet } from "./key-sets.js";
import type { NodeStore } from "./node-store.js";
import { suiteVerify } from "./suite-verify.js";

/* THIS SANDBOX AS AN AUTHOR. Its author id is the hash of an inception statement (`ia…`, authorIdOf) the sandbox's s2s/2
   key signed when the node first wrote, kept once (node4_self) and naming the sandbox's recovery key by the `isr2:`
   fingerprint its identity document publishes, when it has one (the document carries nothing more of it). Every later
   check reads the sandbox's identity document and asks whether the key it signs with now is in force in that key set:
   - it is: the device signs with it;
   - it is not, and the document's `prev` is an s2s/2 vouch by a key of this set: the set takes a `handover` the new key
     signs, wrapping that vouch, by which the new key takes the old one's place, and the old one keeps what it signed up
     to the counts this node reached with it (`retires`);
   - it is not, and the `prev` is the vouch of the recovery key the inception names (the owner recovered the sandbox):
     the same, the new key coming in at the top, the handover removing every key of this sandbox still in force at the
     counts this node reached with it (`removes`), so whatever a thief signed with a stolen key past them is void;
   - otherwise the node writes nothing and says why, rather than start a new author on its own: an s2s/1 document, a
     recovery key the inception does not name, or a missed rotation. The daemon keeps only the latest vouch, so a
     rotation this node never saw (two between two of its checks) leaves the new key's handover waiting on a key the set
     never took in, and only the sandbox's recovery (its recovery key's vouch, handed over as above) brings it back.
   A rotation is handed over as soon as the node sees it: at the next write, delivery or signed page, and at every pass
   of the roles poll (roles.ts), so two rotations in a row are both followed unless both fall between two passes. */

const KEPT_MS = 60_000;

export interface Self {
    readonly author: string;
    readonly set: KeySet;
    readonly state: KeySetState;
    // The device key this sandbox signs with now, and the document that names it.
    readonly signer: string;
    readonly document: SandboxIdentityV2;
    // What a push or a delivery carries so a node holding none of the set reads the signer in (ancestryOf).
    readonly ancestry: readonly KeyStatement[];
}

export interface SelfDeps {
    readonly store: NodeStore;
    readonly identity: IdentityReach;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

// A signature made under s2s/2: its hsig/1 half, or undefined for an s2s/1 one.
const hsigOf = (sig: S2sSignature): string | undefined => ("hsig" in sig ? sig.hsig : undefined);
export const v2Of = (document: SandboxIdentity): SandboxIdentityV2 | undefined => (document.v === 2 ? document : undefined);

// `api.identity.sign` as the protocol's signer, refusing a signature made by any key but `expected`: a rotation between
// reading the document and signing would put another key's signature under this one's id.
export const deviceSigner =
    (identity: IdentityReach, expected: string): PayloadSigner =>
    async (purpose, payload) => {
        const signed = await identity.sign(purpose, payload);
        const sig = hsigOf(signed.sig);
        const document = v2Of(signed.document);
        if (sig === undefined || document === undefined) {
            throw new Error(`this sandbox signed under s2s/1; intentic-network/4 signs with s2s/2 keys only`);
        }
        if (keyIdOf(document.keys.hsig) !== expected) {
            throw new RotatedError();
        }
        return sig;
    };

export class RotatedError extends Error {
    constructor() {
        super(`this sandbox's s2s key changed while it signed; try again`);
    }
}

const isoOf = (at: number): string => new Date(at).toISOString();

// The counts a key that leaves keeps: the last ones this node reached with it on each lane.
const boundsOf = (store: NodeStore, state: KeySetState, key: string) => ({
    upTo: store.lastCount(state.author, key, `public`),
    sealedUpTo: store.lastCount(state.author, key, `sealed`),
    keysUpTo: state.counts.get(key) ?? 0,
});

// The most earlier keys one recovery handover removes (key-statement.ts HANDOVER_REMOVES_MAX).
const REMOVES_MAX = 8;

// The handover that carries the author onto `document`'s key, or why the set cannot follow it.
const handover = (store: NodeStore, at: number, state: KeySetState, document: SandboxIdentityV2): Verdict<HandoverBody> => {
    const vouched = vouchFromDocument(document);
    if (vouched === undefined) {
        return fail(`this sandbox's s2s key changed and its identity document carries no s2s/2 vouch from the key before; the key set cannot follow it`);
    }
    const base = { author: state.author, at: isoOf(at), key: vouched.key, vouch: vouched.vouch };
    if (vouched.vouch.by === `recovery`) {
        if (state.recovery?.fingerprint !== vouched.vouch.fingerprint) {
            const named = state.recovery === undefined ? `whose inception names no recovery key` : `whose inception names another recovery key`;
            return fail(`this sandbox's s2s key was replaced by its recovery key ${vouched.vouch.fingerprint}, and this author was started ${named}; the key set cannot follow it`);
        }
        const own = keysInForce(state).filter((record) => record.key.sandbox === document.sandbox);
        const removes: Removal[] = own.slice(0, REMOVES_MAX).map((record) => ({ key: record.id, ...boundsOf(store, state, record.id) }));
        return pass(handoverStatement({ ...base, removes }));
    }
    const voucher = keyIdOf(vouched.vouch.keys.hsig) ?? ``;
    if (!state.keys.has(voucher)) {
        return fail(
            `this sandbox's s2s key changed more than once since the node last saw it: the identity document keeps only the latest vouch, from a key this author's key set never took in; only a recovery of the sandbox can bring its key back in`,
        );
    }
    return pass(handoverStatement({ ...base, retires: boundsOf(store, state, voucher) }));
};

// The recovery key an inception names: the `isr2:` fingerprint the document publishes, or none (an s2s/1 `isr1:` one is
// not read by intentic-network/4).
const recoveryOf = (document: SandboxIdentityV2): string | undefined => {
    const fingerprint = RecoveryFingerprintSchema.safeParse(document.recovery);
    return fingerprint.success ? fingerprint.data : undefined;
};

// This sandbox's own key set as held; it always verifies, since the node keeps only what does.
const ownSet = (store: NodeStore, author: string): KeySet => {
    const set = heldKeySet(store, author);
    if (!set.ok) {
        throw new Error(`this sandbox's own key set does not verify: ${set.reason}`);
    }
    return set.value;
};

export const createSelf = (deps: SelfDeps) => {
    const { store } = deps;
    let kept: { readonly self: Self; readonly at: number } | undefined;
    let problem: string | undefined;
    let running: Promise<Self> | undefined;

    const inception = async (document: SandboxIdentityV2, signer: string): Promise<string> => {
        const key = { hsig: document.keys.hsig, hkem: document.keys.hkem, sandbox: document.sandbox };
        const recovery = recoveryOf(document);
        const at = isoOf(deps.now());
        const body = recovery === undefined ? inceptionStatement({ key, at }) : inceptionStatement({ key, recovery, at });
        const statement = await signStatement(body, deviceSigner(deps.identity, signer));
        const author = authorIdOf(body);
        const set = checkKeySet(author, [statement], suiteVerify);
        if (!set.ok) {
            throw new Error(`this sandbox's inception does not verify: ${set.reason}`);
        }
        store.setSelf(author, statement, deps.now());
        deps.log(`intentic-network/4: this sandbox is author ${author}`);
        return author;
    };

    // The handover onto the key the document names, signed by that key, kept once it brings the key in.
    const handOver = async (set: KeySet, document: SandboxIdentityV2, signer: string): Promise<KeySet> => {
        const next = handover(store, deps.now(), set.state, document);
        if (!next.ok) {
            throw new Error(next.reason);
        }
        const statement = await signStatement(next.value, deviceSigner(deps.identity, signer));
        const tried = checkKeySet(set.state.author, [...set.used, statement], suiteVerify);
        if (!tried.ok || keyInForce(tried.value.state, signer) === undefined) {
            throw new Error(`the key set did not take this sandbox's new s2s key`);
        }
        const merged = mergeKeySet(store, set.state.author, [statement], deps.now());
        if (!merged.ok) {
            throw new Error(`this sandbox's own key set does not verify: ${merged.reason}`);
        }
        deps.log(`intentic-network/4: author ${set.state.author} now signs with ${signer}`);
        return merged.value;
    };

    const resolve = async (): Promise<Self> => {
        const document = v2Of(await deps.identity.document());
        if (document === undefined) {
            throw new Error(`this sandbox's identity is s2s/1; intentic-network/4 signs with s2s/2 keys only`);
        }
        const signer = keyIdOf(document.keys.hsig);
        if (signer === undefined) {
            throw new Error(`this sandbox's identity document names no hsig/1 key`);
        }
        const author = store.selfAuthor() ?? (await inception(document, signer));
        let set = ownSet(store, author);
        if (keyInForce(set.state, signer) === undefined) {
            set = await handOver(set, document, signer);
        }
        return { author, set, state: set.state, signer, document, ancestry: ancestryOf(set, signer) ?? [] };
    };

    // This sandbox as an author now: kept a minute, one check at a time.
    const ensure = async (fresh = false): Promise<Self> => {
        if (!fresh && kept !== undefined && deps.now() - kept.at < KEPT_MS) {
            return kept.self;
        }
        running ??= resolve().finally(() => {
            running = undefined;
        });
        try {
            const self = await running;
            kept = { self, at: deps.now() };
            problem = undefined;
            return self;
        } catch (error) {
            kept = undefined;
            problem = error instanceof Error ? error.message : String(error);
            throw error;
        }
    };

    return {
        ensure,
        // This sandbox as an author as last checked, without asking anything.
        known: (): Self | undefined => kept?.self,
        // The author id once one was made, without signing anything.
        author: (): string | undefined => store.selfAuthor(),
        // Why the node cannot write, from the last check, or undefined.
        problem: (): string | undefined => problem,
        // The own key set as served: every statement held.
        statements: (): readonly KeyStatement[] => {
            const author = store.selfAuthor();
            return author === undefined ? [] : store.statements(author);
        },
    };
};

export type SelfAuthor = ReturnType<typeof createSelf>;
