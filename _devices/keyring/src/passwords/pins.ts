import { pqPinVerdict, signPqPinVerdict } from "@intentic/sandbox-contract/keyring-seal";
import type { KeyringSandboxKeys } from "@intentic/sandbox-contract/schemas/keyring";
import type { SandboxPin, VaultDocument } from "../vault.js";
import type { VaultAccess } from "./access.js";

// A SANDBOX'S POST-QUANTUM KEY, pinned (2026-12-01). A sandbox shows its seal key's post-quantum half at the same address
// it shows the rest (GET /keyring/keys), and once it is pinned everything sealed to that sandbox (a release, a copy) is
// hybrid. A pin made before then is completed the way it was made: fetched again from the sandbox's own address, and
// taken only when its signing and seal keys are the ones pinned (policy/keyring-seal.ts, the no-downgrade rule's (b)).
// Tried when a value is about to go to that sandbox and once after each unlock, at most every PIN_RECHECK_MS while the
// sandbox shows none, so an older sandbox costs one fetch now and then, never one per use.
//
// Its SIGNING key's post-quantum half (`signPq`, hsig/1) is pinned the same way and at the same moments, taken only when
// its Ed25519 half is the pinned signing key; from then on a grant from that sandbox must carry an hsig/1 signature that
// verifies under it (policy/keyring-seal.ts, rule (d)). A sandbox shows both together, so one fetch completes both.

const PIN_RECHECK_MS = 10 * 60_000;

type Held = { readonly doc: VaultDocument; readonly key: Buffer };

// A sandbox's keys as fetched, made a pin: each post-quantum key only when it belongs with the classical key it extends.
export const pinOfFetched = (keys: KeyringSandboxKeys, now: number): SandboxPin => {
    const verdict = pqPinVerdict(keys.seal, undefined, keys.sealPq);
    const signed = signPqPinVerdict(keys.sign, undefined, keys.signPq);
    const pin: SandboxPin = verdict.kind === "upgrade" ? { sign: keys.sign, seal: keys.seal, fetchedAt: now, sealPq: verdict.pq } : { sign: keys.sign, seal: keys.seal, fetchedAt: now };
    return signed.kind === "upgrade" ? { ...pin, signPq: signed.pq } : pin;
};

// Whether keys fetched now differ from the pin in anything a person should hear about: another signing or seal key, or
// another post-quantum key than the one pinned.
export const pinChanged = (pin: SandboxPin, keys: KeyringSandboxKeys): boolean =>
    pin.sign !== keys.sign ||
    pin.seal !== keys.seal ||
    pqPinVerdict(pin.seal, pin.sealPq, keys.sealPq).kind === "mismatch" ||
    signPqPinVerdict(pin.sign, pin.signPq, keys.signPq).kind === "mismatch";

// The pin a share makes of keys fetched now, given the one before: a signing key's post-quantum half pinned before stays
// while the signing key is the same and the sandbox no longer shows one (rule (d): a missing key changes nothing, so a
// grant from it still needs its hsig/1 signature), and what the pin learnt of the sandbox since (that it sealed post-
// quantum) stays while its keys are the pinned ones.
export const repinOfFetched = (before: SandboxPin | undefined, keys: KeyringSandboxKeys, now: number): SandboxPin => {
    const pin = pinOfFetched(keys, now);
    if (before === undefined) {
        return pin;
    }
    if (pin.signPq === undefined && before.signPq !== undefined && before.sign === keys.sign) {
        pin.signPq = before.signPq;
    }
    if (before.hybridSince !== undefined && !pinChanged(before, keys)) {
        pin.hybridSince = before.hybridSince;
    }
    return pin;
};

export class SandboxPins {
    readonly #checked = new Map<string, number>();

    constructor(private readonly vault: VaultAccess) {}

    // The pin for `sandbox` with its post-quantum keys added, when the sandbox now shows ones it lacks; undefined when
    // nothing changes.
    async #completed(pin: SandboxPin | undefined, sandbox: string): Promise<SandboxPin | undefined> {
        const now = this.vault.deps.now();
        if (pin === undefined || (pin.sealPq !== undefined && pin.signPq !== undefined) || (this.#checked.get(sandbox) ?? Number.NEGATIVE_INFINITY) + PIN_RECHECK_MS > now) {
            return undefined;
        }
        this.#checked.set(sandbox, now);
        const fetched = await this.vault.fetchKeys(sandbox);
        if ("ok" in fetched || fetched.sign !== pin.sign || fetched.seal !== pin.seal) {
            return undefined;
        }
        const completed: SandboxPin = { ...pin };
        const sealed = pqPinVerdict(pin.seal, pin.sealPq, fetched.sealPq);
        if (pin.sealPq === undefined && sealed.kind === "upgrade") {
            completed.sealPq = sealed.pq;
        }
        const signed = signPqPinVerdict(pin.sign, pin.signPq, fetched.signPq);
        if (pin.signPq === undefined && signed.kind === "upgrade") {
            completed.signPq = signed.pq;
        }
        return completed.sealPq === pin.sealPq && completed.signPq === pin.signPq ? undefined : completed;
    }

    // The document with every listed sandbox's pin completed where it can be, committed when one was: the commit seals
    // that sandbox's copies again, now hybrid.
    async complete(held: Held, sandboxes: readonly string[]): Promise<Held> {
        const completed: Record<string, SandboxPin> = {};
        for (const sandbox of sandboxes) {
            const pin = await this.#completed(held.doc.pins[sandbox], sandbox);
            if (pin !== undefined) {
                completed[sandbox] = pin;
            }
        }
        if (Object.keys(completed).length === 0) {
            return held;
        }
        const doc = this.vault.current(held);
        const next = { doc: { ...doc, pins: { ...doc.pins, ...completed } }, key: held.key };
        await this.vault.commit(next);
        return next;
    }

    // Every pin, while the vault is open: run after an unlock.
    async completeAll(): Promise<void> {
        const held = this.vault.held();
        if (held !== undefined) {
            await this.complete(held, Object.keys(held.doc.pins));
        }
    }
}
