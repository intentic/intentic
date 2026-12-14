import type { ShareAccess } from "@intentic/api-contract/ingress";
import {
    base64UrlToBytes,
    bytesToBase64Url,
    ishareMasterKey,
    isharePasswordCheck,
    isharePasswordCheckDigest,
    isharePasswordKey,
    newPasswordSalt,
    type RandomSource,
} from "@intentic/sandbox-contract/crypto";
import type { ShareLinkAccess, ShareLinkAccessInput } from "@intentic/sandbox-contract/schemas/share-link";
import type { StoredLink } from "./share-links-store.js";

// A link's keys (ishare/1, protocol/crypto/ishare.ts): the master every blob's key comes from, made from the link's secret,
// and the password's scrypt key too on a password share. The password is used once, here, and never kept; the master it
// made is, since re-sealing an Update needs it and nobody will type the password again.

export interface AccessKeys {
    // Who may open it, as the platform enforces it: a password share's salt and check digest, never the password.
    readonly platform: ShareAccess;
    // As this sandbox lists it.
    readonly stored: ShareLinkAccess;
    readonly master: Uint8Array;
    // Kept only for a password share, which cannot derive it again without the password; base64url.
    readonly masterKey: string | undefined;
}

// Invitees as the platform keys them: trimmed, lower-cased, once each.
export const inviteEmails = (emails: readonly string[]): string[] => [...new Set(emails.map((email) => email.trim().toLowerCase()))];

const passwordKeys = async (id: string, secret: Uint8Array, password: string, random: RandomSource | undefined): Promise<AccessKeys> => {
    const salt = newPasswordSalt(random);
    const passwordKey = await isharePasswordKey({ id, password, salt });
    const checkDigest = Buffer.from(isharePasswordCheckDigest(isharePasswordCheck(id, passwordKey))).toString("hex");
    const master = ishareMasterKey({ id, secret, passwordKey });
    return { platform: { kind: "password", salt: bytesToBase64Url(salt), checkDigest }, stored: { kind: "password" }, master, masterKey: bytesToBase64Url(master) };
};

export const accessKeys = async (id: string, secret: Uint8Array, access: ShareLinkAccessInput, random: RandomSource | undefined): Promise<AccessKeys> => {
    if (access.kind === "password") {
        return passwordKeys(id, secret, access.password, random);
    }
    const master = ishareMasterKey({ id, secret });
    if (access.kind === "invite") {
        const emails = inviteEmails(access.emails);
        return { platform: { kind: "invite", emails }, stored: { kind: "invite", emails }, master, masterKey: undefined };
    }
    return { platform: { kind: "link" }, stored: { kind: "link" }, master, masterKey: undefined };
};

const bytesOf = (text: string, what: string): Uint8Array => {
    const bytes = base64UrlToBytes(text);
    if (bytes === undefined) {
        throw new Error(`share-links.json holds a ${what} that is not base64url`);
    }
    return bytes;
};

export const secretOf = (link: Pick<StoredLink, "secret">): Uint8Array => bytesOf(link.secret, "link secret");

// The master a link's blobs are sealed under now.
export const masterOf = (link: Pick<StoredLink, "id" | "secret" | "masterKey">): Uint8Array =>
    link.masterKey === undefined ? ishareMasterKey({ id: link.id, secret: secretOf(link) }) : bytesOf(link.masterKey, "master key");
