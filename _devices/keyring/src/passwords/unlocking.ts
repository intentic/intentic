import { errorMessage } from "@intentic/base/errors";
import type { SealedBox } from "@intentic/sandbox-contract/schemas/keyring";
import { unseal } from "@intentic/sandbox-contract/keyring-seal";
import { MASTER_PASSWORD_MIN } from "../protocol.js";
import { MASTER_PASSWORD_PURPOSE } from "../seal.js";
import { looksLikeRecoveryKey } from "../service/recovery.js";
import type { HelloDriver, HelloOpener } from "../consent/consent.js";
import {
    hasMasterPassword,
    helloChallenge,
    type HelloEnrolment,
    type HelloWrap,
    type HelloWrapping,
    helloWrapOf,
    helloWrapOutdated,
    isHelloWrap,
    SCRYPT_COST,
    unwrapHello,
    type Wrap,
    wrapWithHello,
    wrapWithPassphrase,
} from "../vault.js";
import { type Answer, type KeyringDeps, NOT_SET_UP, refuse, type VaultAccess } from "./access.js";

// THE WAYS OF UNLOCKING, changed after setup (2026-11-09). The vault key is wrapped once per way (vault.ts); these ops
// add or take away a wrap, never touching the sealed document:
// - Windows Hello where setup could not enrol it (no session helper yet, Hello skipped or not yet set up in Windows),
//   which otherwise leaves a vault the recovery key alone opens, asked for at every sign-in and every yes;
// - the passphrase the person chooses (the `master` wrap: "master password" until 2026-11-11), asked for instead of the
//   recovery key wherever Hello or polkit cannot answer. The recovery key's wrap is never taken away: it stays the
//   backup for a forgotten passphrase.
// Each asks the person by the way the vault opens now, so adding a way in takes a way in the person already has.

const MASTER_PASSWORD_MAX = 1024;

/** What answers before the passphrase is asked for, as a prompt says it: Windows Hello only where there is a Hello to ask. */
const ownCheck = (hello: HelloDriver | undefined): string => (hello === undefined ? "your computer's own check" : "Windows Hello or your computer's own check");

/** Why a chosen passphrase cannot be kept, or undefined when it can: what setup and set-master-password both check. */
export const passphraseProblem = (passphrase: string): string | undefined => {
    const length = [...passphrase].length;
    if (length < MASTER_PASSWORD_MIN || length > MASTER_PASSWORD_MAX) {
        return `A passphrase needs at least ${String(MASTER_PASSWORD_MIN)} characters.`;
    }
    // The typed box reads a key-shaped answer as a recovery key (recovery.ts), so such a passphrase would never open.
    if (looksLikeRecoveryKey(passphrase)) {
        return "That reads as a recovery key. Choose a passphrase of your own: the recovery key stays as it is.";
    }
    return undefined;
};

const isMaster = (wrap: Wrap): boolean => wrap.method === "passphrase" && wrap.role === "master";

/**
 * The vault key wrapped for Windows Hello (vault.ts wrapWithHello) at setup, add-hello and the rewrap after an unlock,
 * saying in the service's log when DPAPI could not take part or the signature was refused.
 */
export const wrapForHello = async (deps: KeyringDeps, vaultKey: Buffer, enrolment: HelloEnrolment): Promise<HelloWrapping> => {
    const wrapped = await wrapWithHello(vaultKey, enrolment, deps.dpapi);
    if (!wrapped.ok) {
        deps.log?.(`Windows Hello was not wrapped: ${wrapped.reason}`);
    } else if (wrapped.withoutDpapi !== undefined) {
        deps.log?.(
            `the Windows Hello wrap was made without its DPAPI secret (${wrapped.withoutDpapi}): with vault.json, the Hello signature alone opens it, until an unlock where DPAPI answers wraps it again`,
        );
    }
    return wrapped;
};

// A Hello signature an unlock saw that is worth wrapping the vault key under again (Unlocking.rewrapHello): it opened an
// outdated wrap (vault.ts helloWrapOutdated), or it was the pinned key's but the wrap's DPAPI secret did not come back,
// so the passphrase opened the vault instead. Either way it was checked against the pinned key first.
export interface HelloSeen {
    readonly enrolment: HelloEnrolment;
    readonly had: HelloWrap;
}

// Where an unlock is told of one (core.ts hands it to the opener it builds for the unlock's consent).
export interface HelloSlot {
    hello?: HelloSeen;
}

/** The Hello half of a vault opener (consent.ts) for `wrap`: a signature checked against the pin, then the wrap opened. */
export const helloOpener = (deps: KeyringDeps, wrap: HelloWrap, slot: HelloSlot | undefined): HelloOpener => {
    const keep = (signature: Buffer): void => {
        if (slot !== undefined && wrap.publicKey !== undefined) {
            slot.hello = { enrolment: { credential: wrap.credential, challenge: wrap.challenge, signature: Buffer.from(signature), publicKey: wrap.publicKey }, had: wrap };
        }
    };
    const withSignature = async (signature: Buffer): Promise<Buffer | undefined> => {
        const unwrapped = await unwrapHello(wrap, signature, deps.dpapi);
        switch (unwrapped.kind) {
            case "opened":
                if (helloWrapOutdated(wrap, deps.dpapi !== undefined)) {
                    keep(signature);
                }
                return unwrapped.key;
            case "no-secret":
                deps.log?.(`the Windows Hello wrap's DPAPI secret did not come back (${unwrapped.reason}): the passphrase opens Passwords instead`);
                keep(signature);
                return undefined;
            case "not-pinned":
                deps.log?.("refused a Windows Hello signature that is not the pinned key's over the vault's challenge");
                return undefined;
            case "closed":
                return undefined;
        }
    };
    return { credential: wrap.credential, challenge: wrap.challenge, withSignature };
};

export interface UnlockingAccess extends VaultAccess {
    // Writes the vault file with these wraps and the sealed document and open part as they are.
    readonly rewrap: (wraps: readonly Wrap[]) => Promise<void>;
}

export class Unlocking {
    constructor(private readonly vault: UnlockingAccess) {}

    /** Windows Hello is here and signs, and the vault has no Hello wrap yet: what the app offers to turn on. */
    async helloAddable(): Promise<boolean> {
        const file = this.vault.file();
        const hello = this.vault.deps.consent.hello;
        return file !== undefined && hello !== undefined && helloWrapOf(file.wraps) === undefined && (await hello.available());
    }

    async addHello(): Answer<"add-hello"> {
        const file = this.vault.file();
        if (file === undefined) {
            return refuse("locked", NOT_SET_UP);
        }
        if (helloWrapOf(file.wraps) !== undefined) {
            return refuse("declined", "Windows Hello unlocks Passwords on this computer already.");
        }
        const hello = this.vault.deps.consent.hello;
        if (hello === undefined || !(await hello.available())) {
            return refuse("unavailable", "Windows Hello is not available here. Set up a PIN, face or fingerprint in Windows Settings › Accounts › Sign-in options, then try again.");
        }
        const opened = await this.vault.open(file, {
            title: "Turn on Windows Hello for Passwords?",
            message: "From now on Windows Hello unlocks Passwords and answers its questions. Your recovery key still opens it if Hello is ever reset.",
            person: true,
        });
        if ("ok" in opened) {
            return opened;
        }
        const challenge = helloChallenge();
        const enrolled = await hello.enrol(this.vault.deps.helloCredential, challenge, {
            title: "Turn on Windows Hello for Passwords",
            message: "Confirm with Windows Hello: from now on it unlocks Passwords on this computer.",
        });
        if (!enrolled.ok) {
            await this.vault.record({ op: "add-hello", outcome: "refused", reason: enrolled.reason });
            return enrolled.cancelled ? refuse("declined", "Windows Hello was not turned on: the person said no.") : refuse("unavailable", `Windows Hello could not be turned on: ${enrolled.reason}.`);
        }
        const wrapped = await wrapForHello(this.vault.deps, opened.key, { credential: this.vault.deps.helloCredential, challenge, signature: enrolled.value.signature, publicKey: enrolled.value.publicKey });
        if (!wrapped.ok) {
            await this.vault.record({ op: "add-hello", outcome: "refused", reason: wrapped.reason });
            return refuse("unavailable", `Windows Hello could not be turned on: ${wrapped.reason}.`);
        }
        const latest = this.vault.file() ?? file;
        await this.vault.rewrap([...latest.wraps.filter((wrap) => !isHelloWrap(wrap)), wrapped.wrap]);
        await this.vault.record({ op: "add-hello", outcome: "done", asked: opened.asked, how: opened.how });
        return { ok: true };
    }

    /**
     * An unlock's Hello signature used once more (HelloSeen): a fresh `hello2` wrap over the same credential, challenge
     * and pinned key, so no second gesture is asked, in place of the one it saw. Only a wrap that gains something is
     * written: one made without DPAPI again, over one made without it, is left as it is.
     */
    async rewrapHello(slot: HelloSlot, vaultKey: Buffer): Promise<void> {
        const seen = slot.hello;
        if (seen === undefined) {
            return;
        }
        try {
            const wrapped = await wrapForHello(this.vault.deps, vaultKey, seen.enrolment);
            const file = this.vault.file();
            if (!wrapped.ok || file === undefined || (seen.had.method === "hello2" && seen.had.dpapi === undefined && wrapped.wrap.dpapi === undefined)) {
                return;
            }
            await this.vault.rewrap([...file.wraps.filter((wrap) => !isHelloWrap(wrap)), wrapped.wrap]);
            await this.vault.record({ op: "hello-rewrap", outcome: "done", how: wrapped.wrap.dpapi === undefined ? "hello2" : "hello2+dpapi" });
        } catch (error) {
            // The unlock went through: the old wrap stays, and the next unlock tries again.
            this.vault.deps.log?.(`the Windows Hello wrap could not be written again: ${errorMessage(error)}`);
        } finally {
            seen.enrolment.signature.fill(0);
        }
    }

    async setMasterPassword(sealed: SealedBox): Answer<"set-master-password"> {
        const file = this.vault.file();
        if (file === undefined) {
            return refuse("locked", NOT_SET_UP);
        }
        const had = hasMasterPassword(file.wraps);
        const opened = await this.vault.open(file, {
            title: had ? "Change your passphrase?" : "Set a passphrase for Passwords?",
            message: `Passwords will ask for it whenever ${ownCheck(this.vault.deps.consent.hello)} can't answer. Your recovery key keeps working as the backup, for the day you forget it.`,
            person: true,
        });
        if ("ok" in opened) {
            return opened;
        }
        let password: string;
        try {
            password = unseal(opened.doc.inbox, sealed, MASTER_PASSWORD_PURPOSE);
        } catch {
            return refuse("bad-grant", "The passphrase was not sealed to this keyring's inbox for a passphrase.");
        }
        const problem = passphraseProblem(password);
        if (problem !== undefined) {
            return refuse("declined", problem);
        }
        const master = await wrapWithPassphrase(opened.key, password, this.vault.deps.scrypt ?? SCRYPT_COST, "master");
        const latest = this.vault.file() ?? file;
        // First, so the answer typed most often is the first one tried (vault.ts unwrapPassphrase).
        await this.vault.rewrap([master, ...latest.wraps.filter((wrap) => !isMaster(wrap))]);
        await this.vault.record({ op: "master-password", outcome: "done", target: had ? "changed" : "set", asked: opened.asked, how: opened.how });
        return { ok: true };
    }

    async removeMasterPassword(): Answer<"remove-master-password"> {
        const file = this.vault.file();
        if (file === undefined) {
            return refuse("locked", NOT_SET_UP);
        }
        if (!hasMasterPassword(file.wraps)) {
            return refuse("unknown", "Passwords has no passphrase on this computer.");
        }
        const opened = await this.vault.open(file, {
            title: "Remove your passphrase?",
            message: `Passwords will ask for your recovery key instead wherever ${ownCheck(this.vault.deps.consent.hello)} can't answer.`,
            person: true,
        });
        if ("ok" in opened) {
            return opened;
        }
        const latest = this.vault.file() ?? file;
        await this.vault.rewrap(latest.wraps.filter((wrap) => !isMaster(wrap)));
        await this.vault.record({ op: "master-password", outcome: "done", target: "removed", asked: opened.asked, how: opened.how });
        return { ok: true };
    }
}
