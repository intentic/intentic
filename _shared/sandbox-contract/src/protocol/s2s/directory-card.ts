import { S2S_CARD_VALID_MAX_MS, type S2sDirectoryCard, S2sDirectoryCardSchema } from "../../schemas/s2s-directory.js";
import type { SandboxIdentity } from "../../schemas/s2s-identity.js";
import { normalizeAddress } from "./address.js";
import { canonicalBytes } from "./canonical.js";
import type { S2sKeySetV2 } from "./keys.js";
import { s2sSign, s2sVerify } from "./sign.js";

// DIRECTORY CARDS (schemas/s2s-directory.ts): a sandbox's signed word about
// itself, made under its current key set and checked against the identity document served at the card's own address.
// Pure: no fetch, no clock but the one passed. A check says whether the card is what it says about that document; it
// says nothing about whether what the card says is true, which nobody but its readers can weigh.

// How far ahead of the reader's clock a card may be dated, as for an envelope or an attestation.
const ISSUED_AHEAD_MAX_MS = 5 * 60 * 1000;

// What the sandbox says of itself, and when; the rest (its version, its type, its key's fingerprint, the signature) is
// filled in by signing.
export type DirectoryCardInput = Omit<S2sDirectoryCard, "v" | "type" | "fingerprint" | "sig">;

// Why the dates cannot be: none, or the reason in words.
const datesProblem = (issuedAt: number, validUntil: number): string | undefined => {
    if (validUntil <= issuedAt) {
        return "it lapses before it was made";
    }
    return validUntil - issuedAt > S2S_CARD_VALID_MAX_MS ? "it claims to be valid for more than a week" : undefined;
};

// The bytes the signature is over: the card without `sig`, every field this build does not know included.
const signedBodyOf = (card: S2sDirectoryCard): Uint8Array => {
    const { sig: _sig, ...rest } = card;
    return canonicalBytes(rest);
};

/** A card for the input, signed by this key set under `card`. Throws on text the schema refuses or dates past a week. */
export const signDirectoryCard = (input: DirectoryCardInput, keySet: S2sKeySetV2): S2sDirectoryCard => {
    const problem = datesProblem(input.issuedAt, input.validUntil);
    if (problem !== undefined) {
        throw new RangeError(`a directory card cannot be signed: ${problem}`);
    }
    const unsigned = {
        v: 1 as const,
        type: "directory-card" as const,
        sandbox: input.sandbox,
        address: input.address,
        fingerprint: keySet.fingerprint,
        name: input.name,
        description: input.description,
        keywords: [...input.keywords],
        languages: [...input.languages],
        offers: [...input.offers],
        ...(input.personal === true ? { personal: true } : {}),
        seq: input.seq,
        issuedAt: input.issuedAt,
        validUntil: input.validUntil,
    };
    const signed = { ...unsigned, sig: s2sSign("card", canonicalBytes(unsigned), keySet) };
    // Parsed last, so a card that would not read back (a name too long, a keyword with a line break) is never signed out.
    const parsed = S2sDirectoryCardSchema.safeParse(signed);
    if (!parsed.success) {
        throw new RangeError(`a directory card cannot be signed: ${parsed.error.issues[0]?.message ?? "it does not read as one"}`);
    }
    return signed;
};

export type DirectoryCardCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export interface DirectoryCardCheckOptions {
    // The reader's clock, in epoch milliseconds.
    readonly now: number;
}

// Whether the address the card names is one the document stands for: its host, or an own domain it lists.
const addressOf = (card: S2sDirectoryCard, doc: SandboxIdentity): boolean => {
    const address = normalizeAddress(card.address);
    return address !== undefined && (address === normalizeAddress(doc.host) || doc.domains.some((domain) => normalizeAddress(domain) === address));
};

/**
 * Whether a card is what it says about the sandbox whose document is given (one the caller already verified with
 * verifyIdentity, and fetched from the card's own address or had from its sandbox): it names that sandbox, an address
 * the document stands for and the document's current key, it is current as of `now`, and its signature verifies under
 * that key for `card`. A card signed by a key the sandbox has since rotated away from is refused: it signs a new one.
 */
export const verifyDirectoryCard = (card: S2sDirectoryCard, doc: SandboxIdentity, opts: DirectoryCardCheckOptions): DirectoryCardCheck => {
    const failed = (reason: string): DirectoryCardCheck => ({ ok: false, reason });
    if (doc.v !== 2) {
        return failed("its sandbox's identity is still s2s/1, which signs no card");
    }
    if (card.sandbox !== doc.sandbox) {
        return failed(`it names sandbox ${card.sandbox.slice(0, 100)}, but its address serves ${doc.sandbox}`);
    }
    if (card.fingerprint !== doc.fingerprint) {
        return failed(`it was signed by key ${card.fingerprint}, which is not its sandbox's current key ${doc.fingerprint}`);
    }
    if (!addressOf(card, doc)) {
        return failed(`its address ${card.address} is neither its sandbox's host nor an own domain its identity lists`);
    }
    const dates = datesProblem(card.issuedAt, card.validUntil);
    if (dates !== undefined) {
        return failed(dates);
    }
    if (card.issuedAt > opts.now + ISSUED_AHEAD_MAX_MS) {
        return failed(`it is dated ${new Date(card.issuedAt).toISOString()}, ahead of this clock`);
    }
    if (card.validUntil <= opts.now) {
        return failed(`it lapsed at ${new Date(card.validUntil).toISOString()}`);
    }
    return s2sVerify("card", signedBodyOf(card), card.sig, doc.keys) ? { ok: true } : failed("its signature does not verify");
};
