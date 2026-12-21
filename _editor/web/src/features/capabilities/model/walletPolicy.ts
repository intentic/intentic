import type { WalletPolicy } from "@intentic/api-contract";
import { WalletConfigSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { normalizeHostPattern } from "@intentic/sandbox-contract/policy/secret-hosts";
import { queryClient } from "../../../lib/queryPersistence";
import { apiClient } from "../../../lib/useApi";
import { walletKeys } from "../../wallet/walletKeys";

/* THE WALLET CARD'S CAPS GO TO THE PLATFORM FROM HERE, the browser the owner is signed into, and from nowhere else. */

// The platform's own bounds on a host list (api-contract WalletPolicySchema).
const HOSTS_MAX = 200;
const HOST_MAX = 253;

// A host list as the form holds it (one per line or comma-separated), in the spelling the daemon reads the same text in
// (payment-offer.ts `hostListOf`): lowercased, a URL cut to its host. An entry that is no host name is kept as typed
// rather than dropped, so a list the owner wrote never reaches the signer empty, which it reads as "any host".
export const walletHostsOf = (text: string | undefined): string[] => {
    const entries = (text ?? ``)
        .split(/[\n,]/)
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ``)
        .map((entry) => normalizeHostPattern(entry) ?? entry.toLowerCase().slice(0, HOST_MAX));
    return [...new Set(entries)].slice(0, HOSTS_MAX);
};

// What the signer holds the wallet to. Left empty, the "without your approval" ceiling is the per-payment one, which is
// how every wallet behaved before the platform asked for approvals itself.
export const walletPolicyOf = (config: Readonly<Record<string, string>>): WalletPolicy => {
    const wallet = WalletConfigSchema.parse(config);
    return {
        network: wallet.network,
        perPaymentMaxUsd: wallet.perPaymentMaxUsd,
        dailyCapUsd: wallet.dailyCapUsd,
        unaskedMaxUsd: wallet.unaskedMaxUsd ?? wallet.perPaymentMaxUsd,
        allowHosts: walletHostsOf(wallet.allow),
        denyHosts: walletHostsOf(wallet.deny),
        requirePasskey: wallet.requirePasskey === `on`,
    };
};

// The platform's wallet over the owner's session, or a suite's stand-in for it.
type PolicyWrite = (policy: WalletPolicy) => Promise<WalletPolicy>;

// The wallet's page reads the platform's numbers, which this write just changed.
export const pushWalletPolicy = async (
    config: Readonly<Record<string, string>>,
    setPolicy: PolicyWrite = (policy) => apiClient.wallet.setPolicy(policy),
): Promise<void> => {
    const policy = walletPolicyOf(config);
    await setPolicy(policy);
    await queryClient.invalidateQueries({ queryKey: walletKeys(policy.network) });
};
