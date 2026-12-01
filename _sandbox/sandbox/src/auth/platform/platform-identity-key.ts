import { createPublicKey } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { serialLock } from "@intentic/base/async";
import { isMissing } from "@intentic/base/errors";
import { writeFileAtomic } from "@intentic/base/fs";
import type { Logger } from "pino";

// The public half of the key the platform signs identity assertions with (sandbox-contract policy/identity-assertion.ts).
// A hosted machine is handed it in its env (PLATFORM_IDENTITY_KEY), since it boots before it first announces; every
// sandbox then learns the newest from each announce answer, so one started by any `ic` has it within seconds of its
// first announce and follows a rotation within the hour.
// (2026-11-09) The newest key an announce taught is kept on /history too, and read back at boot when the env names none:
// a sandbox restarted while the platform was down otherwise refused every email-code sign-in (PLATFORM_KEY_UNKNOWN after
// the sign-in's wait), though the browser held an assertion signed before the outage. The env still wins at boot, and
// a newer announce replaces the file. Rejected: keeping it in memory only, on the reasoning that a daemon which cannot
// reach the platform has no assertion to verify; the browser asks the platform for the assertion, not the daemon.
// (2026-12-01) The file is read at boot even when the env names a key, since a kept key is also the evidence that an
// announce taught one (`announced`), which the hybrid key's twin of this holder pins on (platform-hybrid-key.ts).

// A key the platform hands this daemon, `K` as the verifier holds it. PlatformIdentityKey is the Ed25519 one (SPKI PEM);
// platform-hybrid-key.ts holds its hsig/1 twin the same way.
export interface PlatformKey<K> {
    readonly current: () => K | undefined;
    // Takes a key the platform announced; one that does not parse is ignored, keeping the last good one.
    readonly learn: (text: string) => void;
    // The key, waiting up to `waitMs` for the first one when none is known yet.
    readonly settled: (waitMs: number) => Promise<K | undefined>;
    // Whether an announce answer has handed this daemon the key, this run or before a restart (the file kept on
    // /history): the platform that answered it knows what this daemon verifies. A key from the env alone says nothing
    // of the kind.
    readonly announced: () => boolean;
}

export type PlatformIdentityKey = PlatformKey<string>;

// Where the newest announced key is kept between restarts.
export interface StoredIdentityKey {
    // Undefined when nothing was kept.
    readonly read: () => Promise<string | undefined>;
    readonly write: (pem: string) => Promise<void>;
}

// A plain file rather than a converted document: one PEM, written whole, whose format its standard fixes rather than this
// build, like session-secret beside it. 0644: a public key.
export const fileIdentityKey = (historyRoot: string): StoredIdentityKey =>
    // Spelled where it is joined, as every /history path is, so the state table's coverage test sees it built.
    storedKeyAt(join(historyRoot, "platform-identity-key.pem"));

// One key in one file, read whole and written whole.
export const storedKeyAt = (path: string): StoredIdentityKey => {
    return {
        read: async () => {
            try {
                return await readFile(path, "utf8");
            } catch (error) {
                if (isMissing(error)) {
                    return undefined;
                }
                throw error;
            }
        },
        write: (pem) => writeFileAtomic(path, pem, 0o644),
    };
};

const isEd25519PublicKey = (pem: string): boolean => {
    try {
        return createPublicKey(pem).asymmetricKeyType === "ed25519";
    } catch {
        // allow(silent-catch): text that does not parse as a key is the answer itself, not a fault: it is no key of ours.
        return false;
    }
};

export interface PlatformIdentityKeyOptions {
    readonly stored?: StoredIdentityKey;
    // Says a kept key that could not be read or written; neither stops the daemon, which learns the key again from the
    // next announce.
    readonly logger?: Pick<Logger, "warn">;
}

// The text of a key and what it parses to, kept together so an announce naming the same key again changes nothing.
interface Held<K> {
    readonly text: string;
    readonly key: K;
}

// A platform key that starts from the env, falls back to the one an announce taught before a restart, and follows every
// announce after; `parse` says what counts as one, and `what` names it in a warning.
export const createPlatformKey = <K>(
    initial: string,
    parse: (text: string) => K | undefined,
    what: string,
    { stored, logger }: PlatformIdentityKeyOptions = {},
): PlatformKey<K> => {
    const fromEnv = initial === "" ? undefined : parse(initial);
    let held: Held<K> | undefined = fromEnv === undefined ? undefined : { text: initial, key: fromEnv };
    let announced = false;
    let waiters: Array<(learned: K) => void> = [];
    // The key the file holds, as far as this process knows: an announce naming it again writes nothing.
    let kept: string | undefined;
    // One write at a time, in the order the keys were learned, so a rotation's older key never lands last.
    const writes = serialLock();
    const take = (next: Held<K>): void => {
        held = next;
        const woken = waiters;
        waiters = [];
        for (const wake of woken) {
            wake(next.key);
        }
    };
    // Read once at boot. A kept key says an announce taught one before, whatever the env holds; it is the key only when
    // the env named none and no announce has taught one meanwhile, which is newer.
    if (stored !== undefined) {
        void stored.read().then(
            (text) => {
                kept ??= text;
                const key = text === undefined ? undefined : parse(text);
                if (text !== undefined && key !== undefined) {
                    announced = true;
                    if (held === undefined) {
                        take({ text, key });
                    }
                }
            },
            (error: Error) => logger?.warn({ err: error }, `the platform's ${what} kept on /history could not be read`),
        );
    }
    return {
        current: () => held?.key,
        learn: (text) => {
            const key = parse(text);
            if (key === undefined) {
                return;
            }
            announced = true;
            if (text !== held?.text) {
                take({ text, key });
            }
            if (stored !== undefined && text !== kept) {
                kept = text;
                void writes(() => stored.write(text)).catch((error: Error) => logger?.warn({ err: error }, `the platform's ${what} was not kept on /history`));
            }
        },
        settled: (waitMs) => {
            if (held !== undefined || waitMs <= 0) {
                return Promise.resolve(held?.key);
            }
            return new Promise((resolve) => {
                const wake = (learned: K): void => {
                    clearTimeout(timer);
                    resolve(learned);
                };
                const timer = setTimeout(() => {
                    waiters = waiters.filter((waiter) => waiter !== wake);
                    resolve(held?.key);
                }, waitMs);
                waiters.push(wake);
            });
        },
        announced: () => announced,
    };
};

export const createPlatformIdentityKey = (initial: string, options: PlatformIdentityKeyOptions = {}): PlatformIdentityKey =>
    createPlatformKey(initial, (pem) => (isEd25519PublicKey(pem) ? pem : undefined), "identity key", options);
