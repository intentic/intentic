import { type MintedProvider, MINTED_PROVIDERS, mintedVariant } from "@intentic/sandbox-contract/models/provider-specs";
import type { AnswerWatch } from "../../usage/drift/answer-vocabulary.js";
import type { HeadroomReading, HeadroomSource, HeadroomTarget } from "../../usage/headroom.js";
import { readMuseUsage } from "../../usage/muse/muse-usage.js";
import { readZaiUsage } from "../../usage/zai/zai-usage.js";
import { opt } from "../../opt.js";
import { META_LOGIN_HOSTS, MUSE_USER_AGENT } from "./meta-login.js";
import type { StoredKeyAccount } from "./minted-credentials.js";
import type { MintedSlice } from "./minted-provider.js";

// What each minted account has left, read from its vendor with the credential its sign-in left here. Each vendor keeps the
// figure somewhere else: Z.ai tells the key, on the host of the estate that minted it; Meta tells the sign-in's token, in
// the answer that issues the key.

interface UsageAccess {
    readonly fetchFn: typeof fetch;
    readonly watch: AnswerWatch;
}

interface MintedUsage {
    // The shortest gap between two background reads of one account, where the vendor rations them.
    readonly minAgeMs?: number;
    // How this account is asked; undefined for one holding nothing its vendor would tell.
    readonly reader: (account: StoredKeyAccount, access: UsageAccess) => (() => Promise<HeadroomReading>) | undefined;
}

// `Record`, so a minted provider added without a reader is a compile error rather than a meter that never fills.
const USAGE: Record<MintedProvider, MintedUsage> = {
    meta: {
        // Muse Code asks once as it starts, and Meta answers a second ask soon after with a 429; its turns report as they run.
        minAgeMs: 5 * 60_000,
        reader: ({ signInToken }, access) =>
            signInToken === undefined
                ? undefined
                : () => readMuseUsage({ signInToken, url: META_LOGIN_HOSTS.mint, userAgent: MUSE_USER_AGENT, ...access }),
    },
    zai: {
        reader: ({ apiKey, variant }, access) => {
            const base = mintedVariant("zai", variant)?.catalogBase;
            return base === undefined ? undefined : () => readZaiUsage({ apiKey, base, ...access });
        },
    },
};

/** The headroom of every minted provider's accounts: one target per account its vendor can be asked about. */
export const mintedHeadroom = ({ minted }: MintedSlice, watch: AnswerWatch, fetchFn: typeof fetch = fetch): HeadroomSource => ({
    targets: async () => {
        const listed = await Promise.all(
            MINTED_PROVIDERS.map(async (provider): Promise<HeadroomTarget[]> => {
                const { minAgeMs, reader } = USAGE[provider];
                return (await minted[provider].store.credentials()).flatMap((account) => {
                    const read = reader(account, { fetchFn, watch });
                    return read === undefined ? [] : [{ key: account.id, provider, read, whole: true, ...opt("minAgeMs", minAgeMs) }];
                });
            }),
        );
        return listed.flat();
    },
});
