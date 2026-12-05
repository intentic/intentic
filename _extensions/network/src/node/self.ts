import type { IdentityReach } from "@intentic/extension-api";
import {
    checkKeyLog,
    fail,
    genesisStatement,
    type KeyLogState,
    type KeyStatement,
    type KeyStatementBody,
    keyIdOf,
    keyInForce,
    keysInForce,
    nextStatement,
    type PayloadSigner,
    pass,
    RecoveryFingerprintSchema,
    type Removal,
    signStatement,
    type Verdict,
    vouchFromDocument,
} from "@intentic/network-protocol";
import type { S2sSignature, SandboxIdentity, SandboxIdentityV2 } from "@intentic/sandbox-contract/schemas/s2s";
import type { NodeStore } from "./node-store.js";
import { suiteVerify } from "./suite-verify.js";

/* THIS SANDBOX AS AN AUTHOR. Its author id is the key id of the s2s/2 key it held when the node first wrote: a genesis
   statement that key signs, kept once (node3_self), naming the sandbox's recovery key by the `isr2:` fingerprint its
   identity document publishes, when it has one (the document carries nothing more of it). Every later check reads the
   sandbox's identity document and asks whether the key it signs with now is in force in that key log:
   - it is: the device signs with it;
   - it is not, and the document's `prev` is an s2s/2 vouch by a key in force here: the log takes a vouch statement the
     new key signs, which removes the vouching key at the counts it reached, so the author stays the same;
   - it is not, and the `prev` is the vouch of the recovery key the log names (the owner recovered the sandbox): the
     same, removing every key of this sandbox still in force at the counts this node reached with it, so whatever a
     thief signed with a stolen key past them is void;
   - otherwise (a recovery key the log does not name, two rotations between checks, an s2s/1 document): the node writes
     nothing and says why, rather than start a new author on its own. */

const KEPT_MS = 60_000;

export interface Self {
    readonly author: string;
    readonly state: KeyLogState;
    readonly chain: readonly KeyStatement[];
    // The device key this sandbox signs with now, and the document that names it.
    readonly signer: string;
    readonly document: SandboxIdentityV2;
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
            throw new Error(`this sandbox signed under s2s/1; intentic-network/3 signs with s2s/2 keys only`);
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

// A key leaving at the last counts this node reached with it.
const leaving = (store: NodeStore, author: string, key: string): Removal => ({ key, upTo: store.lastCount(author, key, `public`), sealedUpTo: store.lastCount(author, key, `sealed`) });

// The most keys one vouch statement removes (key-log.ts).
const REMOVES_MAX = 8;

// The vouch statement that carries the author onto `document`'s key, or why the log cannot follow it.
const rotation = (store: NodeStore, at: number, state: KeyLogState, document: SandboxIdentityV2): Verdict<KeyStatementBody> => {
    const vouched = vouchFromDocument(document);
    if (vouched === undefined) {
        return fail(`this sandbox's s2s key changed and its identity document carries no s2s/2 vouch from the key before; the key log cannot follow it`);
    }
    if (vouched.vouch.by === `recovery`) {
        if (state.recovery?.fingerprint !== vouched.vouch.fingerprint) {
            const named = state.recovery === undefined ? `which names no recovery key` : `which names another recovery key`;
            return fail(`this sandbox's s2s key was replaced by its recovery key ${vouched.vouch.fingerprint}, and this author's key log was started ${named}; the key log cannot follow it`);
        }
        const own = keysInForce(state).filter((record) => record.key.sandbox === document.sandbox);
        const removes = own.slice(0, REMOVES_MAX).map((record) => leaving(store, state.author, record.id));
        return pass(nextStatement(state, isoOf(at), { op: `vouch`, key: vouched.key, vouch: vouched.vouch, removes }));
    }
    const voucher = keyIdOf(vouched.vouch.keys.hsig) ?? ``;
    if (keyInForce(state, voucher) === undefined) {
        return fail(`this sandbox's s2s key changed more than once since the node last wrote (the key that vouched for the new one is not in this author's key log); the key log cannot follow it`);
    }
    return pass(nextStatement(state, isoOf(at), { op: `vouch`, key: vouched.key, vouch: vouched.vouch, removes: [leaving(store, state.author, voucher)] }));
};

// The recovery key a genesis names: the `isr2:` fingerprint the document publishes, or none (an s2s/1 `isr1:` one is
// not read by intentic-network/3).
const recoveryOf = (document: SandboxIdentityV2): string | undefined => {
    const fingerprint = RecoveryFingerprintSchema.safeParse(document.recovery);
    return fingerprint.success ? fingerprint.data : undefined;
};

export const createSelf = (deps: SelfDeps) => {
    const { store } = deps;
    let kept: { readonly self: Self; readonly at: number } | undefined;
    let problem: string | undefined;
    let running: Promise<Self> | undefined;

    const checked = (author: string, statements: readonly KeyStatement[]): { readonly state: KeyLogState; readonly chain: readonly KeyStatement[] } => {
        const log = checkKeyLog(author, statements, suiteVerify, { genesis: store.genesisOf(author) });
        if (!log.ok) {
            throw new Error(`this sandbox's own key log does not verify: ${log.reason}`);
        }
        return log.value;
    };

    const genesis = async (document: SandboxIdentityV2, signer: string): Promise<string> => {
        const key = { hsig: document.keys.hsig, hkem: document.keys.hkem, sandbox: document.sandbox };
        const recovery = recoveryOf(document);
        const body = recovery === undefined ? genesisStatement({ key, at: isoOf(deps.now()) }) : genesisStatement({ key, recovery, at: isoOf(deps.now()) });
        const statement = await signStatement(body, deviceSigner(deps.identity, signer));
        checked(signer, [statement]);
        store.setSelf(signer, statement, deps.now());
        deps.log(`intentic-network/3: this sandbox is author ${signer}`);
        return signer;
    };

    const resolve = async (): Promise<Self> => {
        const document = v2Of(await deps.identity.document());
        if (document === undefined) {
            throw new Error(`this sandbox's identity is s2s/1; intentic-network/3 signs with s2s/2 keys only`);
        }
        const signer = keyIdOf(document.keys.hsig);
        if (signer === undefined) {
            throw new Error(`this sandbox's identity document names no hsig/1 key`);
        }
        const author = store.selfAuthor() ?? (await genesis(document, signer));
        let log = checked(author, store.statements(author));
        if (keyInForce(log.state, signer) === undefined) {
            const next = rotation(store, deps.now(), log.state, document);
            if (!next.ok) {
                throw new Error(next.reason);
            }
            const statement = await signStatement(next.value, deviceSigner(deps.identity, signer));
            log = checked(author, [...log.chain, statement]);
            if (keyInForce(log.state, signer) === undefined) {
                throw new Error(`the key log did not take this sandbox's new s2s key`);
            }
            store.addStatements(author, [statement], deps.now());
            deps.log(`intentic-network/3: author ${author} now signs with ${signer}`);
        }
        return { author, state: log.state, chain: log.chain, signer, document };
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
        // The own key log as served: every statement held.
        statements: (): readonly KeyStatement[] => {
            const author = store.selfAuthor();
            return author === undefined ? [] : store.statements(author);
        },
    };
};

export type SelfAuthor = ReturnType<typeof createSelf>;
