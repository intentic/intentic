import { createCipheriv, createDecipheriv } from "node:crypto";
import { AEAD_TAG_BYTES } from "@intentic/sandbox-contract/crypto";
import type { S2sBodyAead } from "@intentic/sandbox-contract/s2s";

// The envelope body's AES-256-GCM (the contract's protocol/s2s/envelope.ts) in Node's own OpenSSL rather than the
// JavaScript the contract falls back to: the same bytes, a hundred times as fast. A body carries a message's files whole and
// is sealed and opened on the thread every request waits on, which a 7 MB message held for 280 ms each way (2026-12-23).
export const nativeAead: S2sBodyAead = (key, nonce, aad) => ({
    encrypt: (plain) => {
        const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: AEAD_TAG_BYTES });
        cipher.setAAD(aad);
        const body = cipher.update(plain);
        return Buffer.concat([body, cipher.final(), cipher.getAuthTag()]);
    },
    // Throws when the tag does not verify, which `final` is where Node says it.
    decrypt: (sealed) => {
        if (sealed.length < AEAD_TAG_BYTES) {
            throw new Error("a sealed body holds at least its tag");
        }
        const at = sealed.length - AEAD_TAG_BYTES;
        const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: AEAD_TAG_BYTES });
        decipher.setAAD(aad);
        decipher.setAuthTag(sealed.subarray(at));
        const plain = decipher.update(sealed.subarray(0, at));
        return Buffer.concat([plain, decipher.final()]);
    },
});
