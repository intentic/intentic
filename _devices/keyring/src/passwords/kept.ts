import type { AuditRecord } from "../audit.js";
import { MINUTE_MS } from "../policy.js";
import type { KeyringSettings } from "../protocol.js";
import { openDocument, type VaultDocument, type VaultFile } from "../vault.js";
import type { KeyringDeps } from "./access.js";
import { askAgainMs, keptUnlockMs, settingsOf } from "./entries.js";

// STAYING UNLOCKED (2026-12-21), for core.ts: the unlock kept across restarts of the service (`keepUnlockedDays`, kept
// in the service's own sealed file, service/standing.ts) and the yes to one password that stands for it again a while
// (`askAgainMinutes`). Convenience first: a restart of the computer no longer locks Passwords, and a password just shown
// does not ask again to be copied. The core holds the vault key; this decides how long, and keeps the file in step.

const ONCE_MS = 10 * MINUTE_MS;

/** The vault as the core holds it while unlocked. */
export interface Unlocked {
    readonly key: Buffer;
    readonly doc: VaultDocument;
    readonly until: number;
}

export interface KeptAccess {
    readonly deps: KeyringDeps;
    readonly file: () => VaultFile | undefined;
    readonly unlocked: () => Unlocked | undefined;
    readonly unlock: (unlocked: Unlocked) => void;
    readonly record: (record: AuditRecord) => Promise<void>;
    // What arrived while the service was down, taken in behind the request that woke it.
    readonly takeIn: (opened: { readonly doc: VaultDocument; readonly key: Buffer }) => void;
}

/** An unlock's length in a prompt's words: "For 30 days, also after a restart," or "For 60 minutes,". */
export const unlockWords = (keptMs: number, minutes: number): string => {
    if (keptMs <= 0) {
        return `For ${String(minutes)} minutes,`;
    }
    const days = Math.round(keptMs / 86_400_000);
    return days >= 3650 ? "Until you lock it, also after a restart," : `For ${String(days)} ${days === 1 ? "day" : "days"}, also after a restart,`;
};

export class KeptUnlock {
    // Whether the kept unlock was looked for since this service started.
    #resumed = false;
    // When the person last said yes to showing, copying or filling each entry, while unlocked (OpenRequest.again).
    readonly #yeses = new Map<string, number>();
    // "Allow once" said to a sandbox's request, until it comes for the value it was allowed.
    readonly #once = new Map<string, number>();

    constructor(private readonly vault: KeptAccess) {}

    /** Once per start of the service: the unlock kept across the restart, opened asking nobody. */
    async resumeOnce(): Promise<void> {
        if (!this.#resumed) {
            this.#resumed = true;
            await this.#resume();
        }
    }

    // Only as long as it lasts and its key still opens this vault.
    async #resume(): Promise<void> {
        const { deps } = this.vault;
        const file = this.vault.file();
        const standing = deps.standing;
        if (file === undefined || standing === undefined || this.vault.unlocked() !== undefined) {
            return;
        }
        let kept: { readonly key: Buffer; readonly until: number } | undefined;
        try {
            kept = await standing.load(deps.now());
        } catch (error) {
            deps.log?.(`the unlock kept across restarts could not be read: ${error instanceof Error ? error.message : "unknown error"}`);
            return;
        }
        if (kept === undefined) {
            return;
        }
        let doc: VaultDocument;
        try {
            doc = openDocument(kept.key, file.sealed);
        } catch {
            kept.key.fill(0);
            deps.log?.("the unlock kept across restarts no longer opens this vault: Passwords is locked");
            await standing.clear();
            return;
        }
        // An unlock kept longer than the person now wants (they shortened it since) ends at what they want now.
        const keptMs = keptUnlockMs(settingsOf(doc));
        if (keptMs <= 0) {
            kept.key.fill(0);
            await standing.clear();
            return;
        }
        const until = Math.min(kept.until, deps.now() + keptMs);
        this.vault.unlock({ key: kept.key, doc, until });
        deps.log?.(`unlocked as it was before the restart, until ${new Date(until).toISOString()}`);
        await this.vault.record({ op: "unlock", outcome: "done", how: "kept" });
        this.vault.takeIn({ key: kept.key, doc });
    }

    /** When an unlock now ends: kept across restarts as long as the person chose, or else after `minutes`. */
    until(settings: KeyringSettings, minutes: number): number {
        const keptMs = keptUnlockMs(settings);
        return this.vault.deps.now() + (keptMs > 0 ? keptMs : minutes * MINUTE_MS);
    }

    /** Keeps the unlock across restarts as `settings` say, or forgets any kept one where they say to lock after minutes. */
    async keep(settings: KeyringSettings): Promise<void> {
        const standing = this.vault.deps.standing;
        const unlocked = this.vault.unlocked();
        if (standing === undefined) {
            return;
        }
        if (unlocked === undefined || keptUnlockMs(settings) <= 0) {
            await standing.clear();
            return;
        }
        await standing.save(unlocked.key, unlocked.until);
    }

    /**
     * After the person changed how long an unlock lasts: a longer one (which set-settings asked them about) runs from
     * now; a shorter one ends where it now would, never later than it was; either is kept across restarts or not as
     * they now say. Any other change of settings leaves the unlock as it was.
     */
    async retime(before: KeyringSettings, after: KeyringSettings): Promise<void> {
        const was = keptUnlockMs(before);
        const now = keptUnlockMs(after);
        if (was === now && before.autoLockMinutes === after.autoLockMinutes) {
            return;
        }
        const unlocked = this.vault.unlocked();
        if (unlocked !== undefined) {
            const at = this.vault.deps.now();
            const until = now > 0 ? (now > was ? at + now : Math.min(unlocked.until, at + now)) : Math.min(unlocked.until, at + after.autoLockMinutes * MINUTE_MS);
            this.vault.unlock({ ...unlocked, until });
        }
        await this.keep(after);
    }

    /** A set-settings answer, the unlock retimed first where it changed how long one lasts (`before`: as they were). */
    async retimeAfter<A extends { readonly ok: false } | { readonly ok: true; readonly settings: KeyringSettings }>(before: KeyringSettings, answer: A): Promise<A> {
        if (answer.ok) {
            await this.retime(before, answer.settings);
        }
        return answer;
    }

    /** The person's Lock: the next unlock, restart or not, asks. */
    async forgetKept(): Promise<void> {
        await this.vault.deps.standing?.clear();
    }

    /** Whether the person said yes to `name` within the last `askAgainMinutes`. */
    saidYesLately(name: string, settings: KeyringSettings): boolean {
        const at = this.#yeses.get(name);
        return at !== undefined && this.vault.deps.now() - at < askAgainMs(settings);
    }

    saidYes(name: string): void {
        this.#yeses.set(name, this.vault.deps.now());
    }

    /** The person allowed `sandbox` one use of `name`: it stands for the value it comes for next, for ten minutes. */
    allowOnce(sandbox: string, name: string): void {
        this.#once.set(`${sandbox} ${name}`, this.vault.deps.now());
    }

    /** Whether that one use was allowed, which it is no more once asked. */
    takeOnce(sandbox: string, name: string): boolean {
        const key = `${sandbox} ${name}`;
        const at = this.#once.get(key);
        this.#once.delete(key);
        return at !== undefined && this.vault.deps.now() - at < ONCE_MS;
    }

    /** At a lock, or the unlock running out: every yes is asked again. */
    forgetYeses(): void {
        this.#yeses.clear();
        this.#once.clear();
    }
}
