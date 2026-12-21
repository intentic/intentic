import type { WalletApproval, WalletApprover, WalletOwnerStatus, WalletPaymentRow, WalletPolicy } from "@intentic/api-contract";
import type { WalletNetwork } from "@intentic/sandbox-contract/schemas/capabilities";
import { atomicToUsd, normalizeUsd, usdToAtomic } from "@intentic/sandbox-contract/protocol/x402";

// THE ACCOUNT'S WALLET AS LIVE STATE (2026-12-21): what the wallet capability's own page reads from the platform (api
// `wallet.status`, `wallet.history`) and the owner's writes to it there (approvers, approvals, a withdrawal, funding).
// One wallet per network, as on the platform. Nothing here signs or moves money: an approval is a row with an id, a
// withdrawal is a history line that settles at once, and funding answers the address a real platform would send to.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const later = (ms: number): string => new Date(Date.now() + ms).toISOString();
const txOf = (seed: string): string => `0x${seed.repeat(64).slice(0, 64)}`;

interface Held {
    policy: Required<WalletPolicy>;
    readonly address: string;
    balanceUsd: string;
    readonly payments: WalletPaymentRow[];
}

const DEFAULT_POLICY = (network: WalletNetwork): Required<WalletPolicy> => ({
    network,
    perPaymentMaxUsd: `1.00`,
    dailyCapUsd: `5.00`,
    unaskedMaxUsd: `1.00`,
    allowHosts: [],
    denyHosts: [],
    requirePasskey: false,
});

// A morning of the agent paying for a few data calls on test money: settled, one still signed, one that lapsed.
const SEEDED = (network: WalletNetwork): WalletPaymentRow[] => [
    {
        id: `pay_7f2c`,
        network,
        kind: `x402`,
        amountUsd: `0.25`,
        host: `api.datafeed.dev`,
        payTo: `0x8f3cA2b19e40d1C0aE5b7F1d2c3B4a5E6f7a8B9c`,
        status: `signed`,
        createdAt: ago(4 * MINUTE_MS),
        validBefore: later(6 * MINUTE_MS),
        approved: `passkey`,
    },
    {
        id: `pay_51ab`,
        network,
        kind: `x402`,
        amountUsd: `0.05`,
        host: `search.example.com`,
        payTo: `0x1A2b3C4d5E6f7a8B9c0D1e2F3a4B5c6D7e8F9a0B`,
        status: `settled`,
        transaction: txOf(`4be1`),
        createdAt: ago(42 * MINUTE_MS),
        validBefore: ago(32 * MINUTE_MS),
        approved: `unasked`,
    },
    {
        id: `pay_09d3`,
        network,
        kind: `x402`,
        amountUsd: `1.50`,
        host: `api.datafeed.dev`,
        payTo: `0x8f3cA2b19e40d1C0aE5b7F1d2c3B4a5E6f7a8B9c`,
        status: `settled`,
        transaction: txOf(`c0de`),
        createdAt: ago(2 * HOUR_MS),
        validBefore: ago(2 * HOUR_MS - 10 * MINUTE_MS),
        approved: `session`,
    },
    {
        id: `pay_e771`,
        network,
        kind: `x402`,
        amountUsd: `0.10`,
        host: `geo.example.org`,
        payTo: `0x2C3d4E5f6A7b8C9d0E1f2A3b4C5d6E7f8A9b0C1d`,
        status: `expired`,
        createdAt: ago(5 * HOUR_MS),
        validBefore: ago(5 * HOUR_MS - 10 * MINUTE_MS),
        approved: `unasked`,
    },
];

const wallets = new Map<WalletNetwork, Held>();
const approvers: WalletApprover[] = [
    {
        credentialId: `d2FsbGV0LWFwcHJvdmVyLWRlbW8`,
        publicKey: {
            alg: -7,
            jwk: { kty: `EC`, crv: `P-256`, x: `f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU`, y: `x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0` },
        },
        rpId: `app.intentic.dev`,
        label: `Ada's laptop`,
        createdAt: ago(9 * 24 * HOUR_MS),
    },
];

const walletOn = (network: WalletNetwork): Held => {
    let held = wallets.get(network);
    if (held === undefined) {
        held = {
            policy: DEFAULT_POLICY(network),
            address: network === `eip155:84532` ? `0x5D1e8a3C2b7F49e0A6c1D3b5E7f9A2c4B6d8E0f1` : `0x7B2e9c4A1d6F38b0E5a2C7d9F1b3A5c8E0d2F4a6`,
            balanceUsd: network === `eip155:84532` ? `18.40` : `42.15`,
            payments: SEEDED(network),
        };
        wallets.set(network, held);
    }
    return held;
};

// The signer's day is the UTC one, as the platform's cap counts it.
const spentToday = (held: Held): string => {
    const utcDay = new Date().toISOString().slice(0, 10);
    const atomic = held.payments
        .filter((payment) => payment.kind === `x402` && payment.status !== `expired` && payment.createdAt.startsWith(utcDay))
        .reduce((sum, payment) => sum + usdToAtomic(payment.amountUsd), 0n);
    return atomicToUsd(atomic);
};

/** wallet.setPolicy: the caps the platform's signer will check every payment against, as written. */
export const writeWalletPolicy = (policy: WalletPolicy): Required<WalletPolicy> => {
    const held = walletOn(policy.network);
    held.policy = { ...held.policy, ...Object.fromEntries(Object.entries(policy).filter(([, value]) => value !== undefined)) };
    return { ...held.policy };
};

/** wallet.status: the wallet as the signer will judge the next payment, and the passkeys pinned to approve. */
export const walletStatus = (network: WalletNetwork): WalletOwnerStatus => {
    const held = walletOn(network);
    return {
        ...held.policy,
        allowHosts: [...held.policy.allowHosts],
        denyHosts: [...held.policy.denyHosts],
        address: held.address,
        spentTodayUsd: spentToday(held),
        balanceUsd: held.balanceUsd,
        approvers: approvers.map((approver) => ({ ...approver })),
    };
};

/** wallet.history: the wallet's payments, newest first. */
export const walletHistory = (network: WalletNetwork, limit = 50): WalletPaymentRow[] =>
    walletOn(network)
        .payments.slice(0, limit)
        .map((payment) => ({ ...payment }));

/** wallet.pinApprover: a passkey added as an approver; the demo takes its co-signature on trust. */
export const pinApprover = (approver: Omit<WalletApprover, `createdAt`>): WalletApprover | undefined => {
    if (approvers.length >= 10) {
        return undefined;
    }
    const pinned: WalletApprover = { ...approver, createdAt: new Date().toISOString() };
    approvers.push(pinned);
    return { ...pinned };
};

export const unpinApprover = (credentialId: string): void => {
    const index = approvers.findIndex((approver) => approver.credentialId === credentialId);
    if (index >= 0) {
        approvers.splice(index, 1);
    }
};

/** Whether any of the account's wallets asks a passkey for its approvals: what a card purchase's approval asks too. */
export const walletsAskPasskey = (): boolean => [...wallets.values()].some((held) => held.policy.requirePasskey);

const approvals = new Map<string, WalletApproval[`method`]>();

/** wallet.approve: an approval good for ten minutes; refused without a passkey where the wallet asks one. */
export const approveOnWallet = (network: WalletNetwork | undefined, cosigned: boolean): WalletApproval | undefined => {
    if (network !== undefined && walletOn(network).policy.requirePasskey && !cosigned) {
        return undefined;
    }
    const approvalId = `appr_${crypto.randomUUID().slice(0, 8)}`;
    const method = cosigned ? `passkey` : `session`;
    approvals.set(approvalId, method);
    return { approvalId, expiresAt: later(10 * MINUTE_MS), method };
};

/** wallet.withdraw: the balance moves to the owner's address, against an approval not spent yet. */
export const withdrawFromWallet = (network: WalletNetwork, to: string, amountUsd: string, approvalId: string): WalletPaymentRow | string => {
    const method = approvals.get(approvalId);
    if (method === undefined) {
        return `That approval is spent or unknown: approve the withdrawal again.`;
    }
    approvals.delete(approvalId);
    const held = walletOn(network);
    if (usdToAtomic(amountUsd) > usdToAtomic(held.balanceUsd)) {
        return `The wallet holds less than that.`;
    }
    held.balanceUsd = atomicToUsd(usdToAtomic(held.balanceUsd) - usdToAtomic(amountUsd));
    const row: WalletPaymentRow = {
        id: `wd_${crypto.randomUUID().slice(0, 6)}`,
        network,
        kind: `withdraw`,
        amountUsd: normalizeUsd(amountUsd),
        host: ``,
        payTo: to,
        status: `settled`,
        transaction: txOf(crypto.randomUUID().replaceAll(`-`, ``).slice(0, 8)),
        createdAt: new Date().toISOString(),
        validBefore: later(10 * MINUTE_MS),
        approved: method,
    };
    held.payments.unshift(row);
    return { ...row };
};

/** wallet.fund: Circle's faucet on the testnet; on mainnet, an on-ramp page for the wallet's address. */
export const fundingFor = (network: WalletNetwork): { url: string; kind: `onramp` | `faucet` } =>
    network === `eip155:84532`
        ? { url: `https://faucet.circle.com/`, kind: `faucet` }
        : { url: `https://pay.coinbase.com/buy/select-asset?addresses=${walletOn(network).address}`, kind: `onramp` };
