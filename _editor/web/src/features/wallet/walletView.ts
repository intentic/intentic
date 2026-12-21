import type { WalletOwnerStatus, WalletPaymentRow } from "@intentic/api-contract";
import type { WalletNetwork } from "@intentic/sandbox-contract/schemas/capabilities";
import { explorerTransactionUrl, isWalletAddress, usdToAtomic, walletUsdcOf } from "@intentic/sandbox-contract/protocol/x402";
import type { IconName, MeterTone, StatusVariant } from "@intentic/ui";
import { formatMoney } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";

// THE WALLET AS ITS PAGE READS IT: the platform's answers (api `wallet.status`, `wallet.history`) turned into what is
// drawn. Pure, so the page's words and figures are tested without a page.

const USD = /^\d+(\.\d{1,6})?$/;

/** Dollars the reader's way; the platform's own text where it is no amount. */
export const usdOf = (usd: string): string => (USD.test(usd) ? formatMoney(Number(usd)) : `$${usd}`);

const NETWORK_NAMES = {
    "eip155:8453": () => t(`wallet.network.mainnet`),
    "eip155:84532": () => t(`wallet.network.testnet`),
    "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": () => t(`wallet.network.solana`),
    "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1": () => t(`wallet.network.solanaTestnet`),
} satisfies Record<WalletNetwork, () => string>;

/** The network's name as the wallet's card says it. */
export const networkName = (network: WalletNetwork): string => NETWORK_NAMES[network]();

/** Whether the network pays in test money, which a faucet hands out. */
export const isTestNetwork = (network: WalletNetwork): boolean => network === `eip155:84532` || network === `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`;

/** What the platform does by the owner's hand on this network: buy USDC into it (an onramp, or a faucet on test money),
 * and send it back out. Solana mainnet has no onramp yet; every wallet withdraws. */
export interface WalletDoors {
    readonly fund: boolean;
    readonly withdraw: boolean;
}
export const walletDoors = (network: WalletNetwork): WalletDoors => {
    const evm = walletUsdcOf(network)?.family === `evm`;
    return { fund: evm || isTestNetwork(network), withdraw: true };
};

/** A transaction's page on the network's explorer (a Base hash, a Solana signature), or undefined where there is no
 * transaction (yet). */
export const transactionUrl = (network: string, transaction: string | undefined): string | undefined => explorerTransactionUrl(network, transaction);

/** How much of the day's cap is spent: the meter's fill and its tone, warning from four fifths on. */
export interface SpentToday {
    readonly share: number;
    readonly tone: MeterTone;
    readonly words: string;
}
export const spentToday = (status: Pick<WalletOwnerStatus, `spentTodayUsd` | `dailyCapUsd`>): SpentToday => {
    const cap = usdToAtomic(status.dailyCapUsd);
    const spent = usdToAtomic(status.spentTodayUsd);
    const share = cap === 0n ? 1 : Math.min(1, Number((spent * 1000n) / cap) / 1000);
    return {
        share,
        tone: share >= 0.8 ? `warning` : `accent`,
        words: t(`wallet.status.spentOf`, { spent: usdOf(status.spentTodayUsd), cap: usdOf(status.dailyCapUsd) }),
    };
};

/** A payment's status as its badge says it. */
const STATUS = {
    signed: { variant: `info`, label: () => t(`wallet.history.signed`) },
    settled: { variant: `success`, label: () => t(`wallet.history.settled`) },
    expired: { variant: `neutral`, label: () => t(`wallet.history.expired`) },
} satisfies Record<WalletPaymentRow[`status`], { readonly variant: StatusVariant; readonly label: () => string }>;

/** How the payment was let through: by the limits alone, by the owner's yes, by the owner's yes with a passkey. */
const APPROVED = {
    unasked: { icon: `bolt`, label: () => t(`wallet.history.unasked`) },
    session: { icon: `check`, label: () => t(`wallet.history.approved`) },
    passkey: { icon: `key`, label: () => t(`wallet.history.passkey`) },
} satisfies Record<WalletPaymentRow[`approved`], { readonly icon: IconName; readonly label: () => string }>;

export interface WalletHistoryLine {
    readonly id: string;
    readonly amount: string;
    /** The host paid, or where a withdrawal went. */
    readonly to: string;
    readonly withdrawal: boolean;
    readonly status: { readonly variant: StatusVariant; readonly label: string };
    readonly approved: { readonly icon: IconName; readonly label: string };
    readonly at: number;
    readonly link: string | undefined;
}

export const historyLines = (payments: readonly WalletPaymentRow[]): WalletHistoryLine[] =>
    payments.map((payment) => ({
        id: payment.id,
        amount: usdOf(payment.amountUsd),
        to: payment.kind === `withdraw` ? payment.payTo : payment.host,
        withdrawal: payment.kind === `withdraw`,
        status: { variant: STATUS[payment.status].variant, label: STATUS[payment.status].label() },
        approved: { icon: APPROVED[payment.approved].icon, label: APPROVED[payment.approved].label() },
        at: Date.parse(payment.createdAt),
        link: transactionUrl(payment.network, payment.transaction),
    }));

const isSolana = (network: WalletNetwork): boolean => walletUsdcOf(network)?.family === `svm`;

/** The address field's label: an address of the network's own spelling. */
export const withdrawalAddressLabel = (network: WalletNetwork): string => (isSolana(network) ? t(`wallet.withdraw.toSolana`) : t(`wallet.withdraw.to`));

/** What stops a withdrawal as typed, or undefined when it can be asked for. */
export const withdrawalProblem = (network: WalletNetwork, to: string, amount: string, balanceUsd: string | undefined): string | undefined => {
    const usdc = walletUsdcOf(network);
    if (usdc === undefined || !isWalletAddress(usdc, to.trim())) {
        return isSolana(network) ? t(`wallet.withdraw.badSolanaAddress`) : t(`wallet.withdraw.badAddress`);
    }
    const usd = amount.trim().replace(/^\$/, ``);
    if (!USD.test(usd) || usdToAtomic(usd) === 0n) {
        return t(`wallet.withdraw.badAmount`);
    }
    if (balanceUsd !== undefined && usdToAtomic(usd) > usdToAtomic(balanceUsd)) {
        return t(`wallet.withdraw.overBalance`, { balance: usdOf(balanceUsd) });
    }
    return undefined;
};
