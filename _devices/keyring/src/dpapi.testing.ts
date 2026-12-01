import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Dpapi, DpapiResult } from "./dpapi.js";

export interface FakeDpapi extends Dpapi {
    // Off: every call fails, as DPAPI does for an account with no profile loaded.
    available: boolean;
    readonly calls: { protect: number; unprotect: number };
}

// DPAPI for one account on one computer: a blob is sealed under a key this fake alone holds, so another fake (another
// account, another computer) cannot unprotect it, and a changed blob does not unprotect at all.
export const fakeDpapi = (): FakeDpapi => {
    const accountKey = randomBytes(32);
    const calls = { protect: 0, unprotect: 0 };
    const off = { ok: false, reason: "DPAPI: the fake is switched off" } as const;
    const dpapi: FakeDpapi = {
        available: true,
        calls,
        protect: (secret): Promise<DpapiResult<string>> => {
            calls.protect++;
            if (!dpapi.available) {
                return Promise.resolve(off);
            }
            const iv = randomBytes(12);
            const cipher = createCipheriv("aes-256-gcm", accountKey, iv);
            const data = Buffer.concat([cipher.update(secret), cipher.final()]);
            return Promise.resolve({ ok: true, value: Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64") });
        },
        unprotect: (blob): Promise<DpapiResult<Buffer>> => {
            calls.unprotect++;
            if (!dpapi.available) {
                return Promise.resolve(off);
            }
            const raw = Buffer.from(blob, "base64");
            try {
                const decipher = createDecipheriv("aes-256-gcm", accountKey, raw.subarray(0, 12));
                decipher.setAuthTag(raw.subarray(12, 28));
                return Promise.resolve({ ok: true, value: Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]) });
            } catch {
                // allow(silent-catch): a blob this account did not make is DPAPI's "the data is invalid", which is the answer
                return Promise.resolve({ ok: false, reason: "DPAPI: the data is invalid" });
            }
        },
    };
    return dpapi;
};
