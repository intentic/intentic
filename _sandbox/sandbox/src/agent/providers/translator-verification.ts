/* THE ROUTED ACCOUNTS WHOSE OWNER THE PROVIDER IS WAITING ON, kept until the provider says it is done. Google answers a
   turn on an account it stopped serving with 403 VALIDATION_REQUIRED and a page where the account's owner confirms it;
   nothing in this sandbox lifts that, no wait and no sign-in, only the owner on that page.

   The translator's bench was the only place that ask was kept, and it does not keep it. It is the proxy's in-memory
   verdict, retried on the proxy's own clock (a quarter of an hour to an hour), gone with every restart of the proxy, and
   since 2026-11-28 lifted by the daemon itself whenever the account's quota endpoint answered (it always does: see
   google/account-verification.ts). Each time it went, the account read ready again, the Verify link left its row, and
   the next turn the gateway placed there was refused with the same sentence: radarsuspam14 went ready → blocked (verify)
   → ready seven times on 2026-11-28 alone, the bench lasting as little as three seconds, while the chat kept saying to
   press a link the row no longer showed.

   So the ask is kept here, beside the credentials (the page carries a sign-in continuation), from the first word of it
   (a refusal the gateway was handed, the proxy's bench, or Google's own answer when the account is read), and only
   Google's answer that the account is clear takes it off. The row reads it as a bench needing its owner, which keeps the
   account out of every placement, so no turn is sent there to be refused while it stands. */

import type { TranslatorVerification } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { z } from "zod";
import type { JsonFile } from "../../store/json-file.js";
import { cacheFile } from "../../store/open-document.js";
import { readGoogleVerification } from "../../usage/google/account-verification.js";
import { authFileCooling, type TranslatorAuthFile, verificationUrl } from "../../usage/translator-usage.js";

/** One account the provider is waiting on: the newest page it named for the owner, and since when it has waited (ms). */
export interface AwaitingVerification {
    readonly url: string;
    readonly since: number;
}

/** Each credential (auth file name) the provider is waiting on. */
export type VerificationLedgerContents = Readonly<Record<string, AwaitingVerification>>;

const LedgerSchema = z.record(z.string(), z.object({ url: z.string().startsWith("https://"), since: z.number() }));

// Owner-only, like the credentials beside it; a file the daemon cannot read regrows from the next ask.
export const verificationLedgerFile = (path: string): JsonFile<VerificationLedgerContents> =>
    cacheFile<VerificationLedgerContents>(path, {
        parse: (raw) => {
            const read = LedgerSchema.safeParse(raw);
            return read.success ? read.data : undefined;
        },
        fallback: () => ({}),
        mode: 0o600,
    });

export interface VerificationLedger {
    // Every credential still waiting on its owner. Never rejects: a ledger that cannot be read waits on nobody.
    readonly awaiting: () => Promise<VerificationLedgerContents>;
    // The provider asked for this credential's owner at `url`: kept, the page renewed to the newest. True when it was
    // not waiting before, so the caller says so once.
    readonly want: (name: string, url: string) => Promise<boolean>;
    // The provider said this credential is clear: true when it was waiting, so the caller says so once.
    readonly clear: (name: string) => Promise<boolean>;
}

export const createVerificationLedger = (params: { readonly file?: JsonFile<VerificationLedgerContents> | undefined; readonly now?: () => number }): VerificationLedger => {
    const now = params.now ?? Date.now;
    // Without a file the ledger lives in memory alone, as a test's or a daemon's with nowhere to keep it.
    let held: VerificationLedgerContents = {};
    const read = async (): Promise<VerificationLedgerContents> => (params.file === undefined ? held : params.file.read());
    const update = async (change: (current: VerificationLedgerContents) => VerificationLedgerContents): Promise<void> => {
        if (params.file === undefined) {
            held = change(held);
            return;
        }
        await params.file.update(change);
    };
    return {
        // an unreadable ledger waits on nobody; the next ask writes it again.
        awaiting: () => read().catch((): VerificationLedgerContents => ({})),
        want: async (name, url) => {
            let fresh = false;
            await update((current) => {
                const standing = current[name];
                fresh = standing === undefined;
                return standing?.url === url ? current : { ...current, [name]: { url, since: standing?.since ?? now() } };
            });
            return fresh;
        },
        clear: async (name) => {
            let was = false;
            await update((current) => {
                was = current[name] !== undefined;
                if (!was) {
                    return current;
                }
                const { [name]: _cleared, ...rest } = current;
                return rest;
            });
            return was;
        },
    };
};

// Google's own words for the ask, which a row prints as its reason where the proxy's bench has lapsed, and the gateway
// answers with where it has no other account to send a request to (translator-gateway.ts ownerAsked).
export const VERIFY_REASON = "Verify your account to continue.";

type Cooling = ReturnType<typeof authFileCooling>;

/** The ledger as the translator client uses it: kept from every word of the ask, and settled by the provider's own. */
export interface AccountVerification {
    readonly awaiting: () => Promise<VerificationLedgerContents>;
    // Google's own word on this account, asked at every read of it (google/account-verification.ts): the ask is kept with
    // the newest page Google names, or dropped, and a bench the proxy still holds on the refusal that asked is lifted
    // with it. Never rejects: a check that could not be made, or a ledger that could not be written, leaves it as it was,
    // the first answered as `unanswered`.
    readonly settle: (file: TranslatorAuthFile & { readonly name: string }) => Promise<TranslatorVerification & { readonly freeTier?: boolean }>;
    // Each bench the proxy holds for an owner's verification, kept: the proxy forgets it on its own clock and with every
    // restart. Only one not kept already is news; the page a later check or refusal named is the newer one.
    readonly keepProxyAsks: (files: readonly TranslatorAuthFile[], awaiting: VerificationLedgerContents) => Promise<void>;
    // The proxy's bench of this credential with a standing ask laid over it: the ask outranks the proxy's retry instant,
    // and stands where the bench has lapsed, since only the owner lifts it, with the newest page Google named for it (the
    // proxy's is the refusal's, which a later check renews). An operator's switch stays the operator's.
    readonly over: (file: TranslatorAuthFile, cooling: Cooling, awaiting: AwaitingVerification | undefined) => Cooling;
    // A refusal the gateway was handed on this credential: kept when it is the ask, false when it named no page.
    readonly wanted: (name: string, refusal: string) => Promise<boolean>;
}

export const createAccountVerification = (params: {
    readonly fetchFn: typeof fetch;
    readonly managementUrl: string;
    readonly managementToken: string;
    // Lifts the proxy's bench of one credential (translator.ts): what a cleared ask leaves behind.
    readonly resetQuota: (authIndex: string) => Promise<void>;
    readonly file?: JsonFile<VerificationLedgerContents> | undefined;
}): AccountVerification => {
    const ledger = createVerificationLedger({ file: params.file });
    return {
        awaiting: ledger.awaiting,
        settle: async (file) => {
            const verdict = await readGoogleVerification({ ...params, file });
            if (verdict === undefined) {
                return { verification: "unanswered" };
            }
            if (verdict.wanted) {
                // an ask that could not be kept is kept by the next read, or by the next refusal.
                await ledger.want(file.name, verdict.url).catch(() => false);
                return { verification: "wanted" };
            }
            // The proxy's bench first: a listing read between the two would otherwise find it with no ask kept, and keep it.
            if (authFileCooling(file)?.verify !== undefined && file.auth_index !== undefined) {
                await params.resetQuota(file.auth_index);
            }
            // an ask that could not be dropped is dropped by the next read.
            await ledger.clear(file.name).catch(() => false);
            return { verification: "clear", freeTier: verdict.freeTier };
        },
        keepProxyAsks: async (files, awaiting) => {
            await Promise.all(
                files.flatMap((file) => {
                    const url = authFileCooling(file)?.verify;
                    // an ask that could not be kept here is kept by the next listing, read or refusal.
                    return url === undefined || file.name === undefined || awaiting[file.name] !== undefined ? [] : [ledger.want(file.name, url).catch(() => false)];
                }),
            );
        },
        over: (file, cooling, awaiting) => {
            if (awaiting === undefined || file.disabled === true) {
                return cooling;
            }
            // The proxy's words where its bench is this ask; another bench's (a spent pool's) are not why it waits.
            const reason = cooling?.verify === undefined ? undefined : cooling.reason;
            return { reason: reason ?? VERIFY_REASON, verify: awaiting.url };
        },
        wanted: async (name, refusal) => {
            const url = verificationUrl(refusal);
            if (url === undefined) {
                return false;
            }
            await ledger.want(name, url);
            return true;
        },
    };
};
