import type { SandboxIdentity } from "../../schemas/s2s-identity.js";
import {
    S2S_LISTING_STATEMENT_VALID_MAX_MS,
    type S2sListingAct,
    type S2sListingStatement,
    S2sListingStatementSchema,
    listingPlatformOf,
} from "../../schemas/s2s-listing.js";
import { canonicalBytes } from "./canonical.js";
import type { S2sKeySetV2 } from "./keys.js";
import { s2sSign, s2sVerify } from "./sign.js";

// LISTING STATEMENTS (schemas/s2s-listing.ts): a sandbox's signed word to one platform other than its home, that this
// account there may list it (`consent`), or that its card there is to be dropped (`withdraw`). Pure: no fetch, no clock
// but the one passed. Kept off `@intentic/sandbox-contract/s2s`, which extensions read: import it by its own path.

// How far ahead of the reader's clock a statement may be dated, as for a card or an envelope.
const ISSUED_AHEAD_MAX_MS = 5 * 60 * 1000;

// What the sandbox says, and when; the rest (its version, its type, its key's fingerprint, the signature) is filled in by
// signing.
export type ListingStatementInput = Omit<S2sListingStatement, "v" | "type" | "fingerprint" | "sig">;

const datesProblem = (issuedAt: number, validUntil: number): string | undefined => {
    if (validUntil <= issuedAt) {
        return "it lapses before it was made";
    }
    return validUntil - issuedAt > S2S_LISTING_STATEMENT_VALID_MAX_MS ? "it claims to hold for more than ten minutes" : undefined;
};

// The bytes the signature is over: the statement without `sig`, every field this build does not know included.
const signedBodyOf = (statement: S2sListingStatement): Uint8Array => {
    const { sig: _sig, ...rest } = statement;
    return canonicalBytes(rest);
};

/** A statement for the input, signed by this key set under `listing`. Throws on a platform that is no https origin, a
 * consent naming no account, or dates past ten minutes. */
export const signListingStatement = (input: ListingStatementInput, keySet: S2sKeySetV2): S2sListingStatement => {
    const problem = datesProblem(input.issuedAt, input.validUntil);
    if (problem !== undefined) {
        throw new RangeError(`a listing statement cannot be signed: ${problem}`);
    }
    if (input.act === "consent" && input.account === undefined) {
        throw new RangeError("a listing consent cannot be signed: it names no account");
    }
    const unsigned: Omit<S2sListingStatement, "sig"> = {
        v: 1,
        type: "listing",
        act: input.act,
        sandbox: input.sandbox,
        fingerprint: keySet.fingerprint,
        platform: input.platform,
        issuedAt: input.issuedAt,
        validUntil: input.validUntil,
    };
    // A withdrawal names no account: the field is left out rather than signed as undefined.
    if (input.account !== undefined) {
        unsigned.account = input.account;
    }
    const signed = { ...unsigned, sig: s2sSign("listing", canonicalBytes(unsigned), keySet) };
    // Parsed last, so a statement that would not read back (a platform with a path, an account too long) is never signed out.
    const parsed = S2sListingStatementSchema.safeParse(signed);
    if (!parsed.success) {
        throw new RangeError(`a listing statement cannot be signed: ${parsed.error.issues[0]?.message ?? "it does not read as one"}`);
    }
    return signed;
};

export type ListingStatementCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export interface ListingStatementCheckOptions {
    // What the reader takes it for, and where it is read: a platform checks a statement is for itself, by its own api origin.
    readonly act: S2sListingAct;
    readonly platform: string;
    // A consent's reader: the account it must name (the session's email), compared without regard to case.
    readonly account?: string;
    // The reader's clock, in epoch milliseconds.
    readonly now: number;
}

/**
 * Whether a statement is what the reader takes it for, about the sandbox whose document is given (one the caller already
 * verified with verifyIdentity): this act, for this platform (and for a consent, this account), naming that sandbox and
 * the document's current key, current as of `now`, and signed under that key for `listing`.
 */
export const verifyListingStatement = (statement: S2sListingStatement, doc: SandboxIdentity, opts: ListingStatementCheckOptions): ListingStatementCheck => {
    const failed = (reason: string): ListingStatementCheck => ({ ok: false, reason });
    if (doc.v !== 2) {
        return failed("its sandbox's identity is still s2s/1, which signs no listing");
    }
    if (statement.act !== opts.act) {
        return failed(`it is a ${String(statement.act).slice(0, 40)}, not a ${opts.act}`);
    }
    if (statement.sandbox !== doc.sandbox) {
        return failed(`it names sandbox ${String(statement.sandbox).slice(0, 100)}, but the identity it came with is ${doc.sandbox}'s`);
    }
    if (statement.fingerprint !== doc.fingerprint) {
        return failed(`it was signed by key ${statement.fingerprint}, which is not its sandbox's current key ${doc.fingerprint}`);
    }
    const ours = listingPlatformOf(opts.platform);
    if (ours === undefined || statement.platform !== ours) {
        return failed(`it is for the platform at ${statement.platform}, not this one (${ours ?? opts.platform})`);
    }
    if (opts.act === "consent") {
        const named = statement.account?.trim().toLowerCase();
        if (named === undefined || opts.account === undefined || named !== opts.account.trim().toLowerCase()) {
            return failed(`it lets ${statement.account ?? "no account"} list the sandbox, not this account`);
        }
    }
    const dates = datesProblem(statement.issuedAt, statement.validUntil);
    if (dates !== undefined) {
        return failed(dates);
    }
    if (statement.issuedAt > opts.now + ISSUED_AHEAD_MAX_MS) {
        return failed(`it is dated ${new Date(statement.issuedAt).toISOString()}, ahead of this clock`);
    }
    if (statement.validUntil <= opts.now) {
        return failed(`it lapsed at ${new Date(statement.validUntil).toISOString()}`);
    }
    return s2sVerify("listing", signedBodyOf(statement), statement.sig, doc.keys) ? { ok: true } : failed("its signature does not verify");
};
