import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { isMissing } from "@intentic/base/errors";
import { writeSecretFile } from "@intentic/local-agent";
import { z } from "zod";
import type { DpapiResult } from "../dpapi.js";

// AN UNLOCK KEPT ACROSS RESTARTS (2026-12-21). The vault key lives in the service's memory while unlocked, so every
// restart of the computer locked Passwords, and the person was asked at every sign-in. Intentic puts convenience
// first: an unlock now lasts as long as the person chose (30 days by default, `keepUnlockedDays`), restarts included,
// until it runs out or they press Lock.
//
// To survive a restart the vault key is written to `standing.json` in the vault's folder, sealed for the service's own
// account: under DPAPI for LOCAL SERVICE on Windows (dpapi.ts), under a key derived from the service's own secret on
// Linux (service-key.ts). Either way only the service's account on this computer opens it, as with the vault itself:
// no process of the person's user, the agent's commands included, can read the folder or unseal the blob. What it
// gives up, while it lasts: someone who is an administrator of this computer, or who has its disk without BitLocker,
// can open the vault without the person, as they can open the browser's own saved passwords. An administrator could
// already replace the service's program and wait for the next unlock.
//
// The time it ends is sealed with the key, so a file whose `until` was rewritten opens nothing. Lock removes the file;
// an unlock with `keepUnlockedDays` 0 removes it too.

/** The file in the vault's folder; never carried out of it (an uninstall removes it). */
export const STANDING_FILE = "standing.json";

/** Sealing for the service's own account; a test passes a fake. */
export interface StandingSeal {
    readonly seal: (plain: Buffer) => Promise<DpapiResult<string>>;
    readonly open: (sealed: string) => Promise<DpapiResult<Buffer>>;
}

export interface StandingUnlock {
    // Keeps `vaultKey` until `until`, replacing what was kept. False where it could not be sealed.
    readonly save: (vaultKey: Buffer, until: number) => Promise<boolean>;
    // The kept vault key and when it ends, or undefined where none is kept, it has ended, or it does not open.
    readonly load: (now: number) => Promise<{ readonly key: Buffer; readonly until: number } | undefined>;
    readonly clear: () => Promise<void>;
}

const StandingFileSchema = z.object({ v: z.literal(1), until: z.number().int().positive(), sealed: z.string().min(1).max(8192) }).strict();

const VAULT_KEY_BYTES = 32;

const packed = (vaultKey: Buffer, until: number): Buffer => {
    const end = Buffer.alloc(8);
    end.writeBigUInt64BE(BigInt(until));
    return Buffer.concat([vaultKey, end]);
};

/** A standing unlock kept in `path` (in the vault's own folder `dir`), sealed with `seal`. */
export const fileStanding = (path: string, dir: string, seal: StandingSeal, log?: (message: string) => void): StandingUnlock => {
    const clear = async (): Promise<void> => {
        await rm(path, { force: true });
    };
    return {
        save: async (vaultKey, until) => {
            const sealed = await seal.seal(packed(vaultKey, until));
            if (!sealed.ok) {
                log?.(`the unlock could not be kept across restarts: ${sealed.reason}`);
                await clear();
                return false;
            }
            await writeSecretFile(path, dir, `${JSON.stringify({ v: 1, until, sealed: sealed.value })}\n`);
            return true;
        },
        load: async (now) => {
            let text: string;
            try {
                text = await readFile(path, "utf8");
            } catch (error) {
                if (isMissing(error)) {
                    return undefined;
                }
                throw error;
            }
            const file = StandingFileSchema.safeParse(JSON.parse(text));
            if (!file.success || file.data.until <= now) {
                await clear();
                return undefined;
            }
            const opened = await seal.open(file.data.sealed);
            if (!opened.ok || opened.value.length !== VAULT_KEY_BYTES + 8 || opened.value.readBigUInt64BE(VAULT_KEY_BYTES) !== BigInt(file.data.until)) {
                log?.(`the unlock kept across restarts did not open${opened.ok ? "" : `: ${opened.reason}`}; Passwords is locked`);
                if (opened.ok) {
                    opened.value.fill(0);
                }
                await clear();
                return undefined;
            }
            const key = Buffer.from(opened.value.subarray(0, VAULT_KEY_BYTES));
            opened.value.fill(0);
            return { key, until: file.data.until };
        },
        clear,
    };
};

const AES = "aes-256-gcm";
const STANDING_INFO = "intentic-keyring/standing/v1";

/**
 * Sealing under a key derived from `secret` (the Linux service's own, service-key.ts): AES-256-GCM, the nonce and tag
 * kept with the ciphertext. The secret sits in a file only the service's user reads, beside this one.
 */
export const secretSeal = (secret: () => Promise<Buffer>): StandingSeal => {
    const keyOf = async (): Promise<Buffer> => Buffer.from(hkdfSync("sha256", await secret(), Buffer.alloc(0), STANDING_INFO, 32));
    return {
        seal: async (plain) => {
            const key = await keyOf();
            const nonce = randomBytes(12);
            const cipher = createCipheriv(AES, key, nonce);
            const body = Buffer.concat([cipher.update(plain), cipher.final()]);
            key.fill(0);
            return { ok: true, value: Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64") };
        },
        open: async (sealed) => {
            const raw = Buffer.from(sealed, "base64");
            if (raw.length < 28) {
                return { ok: false, reason: "too short" };
            }
            const key = await keyOf();
            try {
                const decipher = createDecipheriv(AES, key, raw.subarray(0, 12));
                decipher.setAuthTag(raw.subarray(12, 28));
                return { ok: true, value: Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]) };
            } catch {
                return { ok: false, reason: "it was sealed under another key" };
            } finally {
                key.fill(0);
            }
        },
    };
};
