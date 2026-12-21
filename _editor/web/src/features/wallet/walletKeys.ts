import type { WalletNetwork } from "@intentic/sandbox-contract/schemas/capabilities";
import { UNPERSISTED } from "../../lib/queryPersistence";

// The wallet's reads, keyed by network: the account's, not a sandbox's, so every sandbox's wallet page and every card
// share one read. Kept in memory only: a balance read from disk after a reload would be a figure nobody asked for.
export const walletKey = (network: WalletNetwork, part: `status` | `history`): unknown[] => [`wallet`, network, part, UNPERSISTED];
export const walletKeys = (network: WalletNetwork): unknown[] => [`wallet`, network];

// The cards for one purchase each (api `wallet.cards`): the account's, on no network, so the wallet's page and every card
// offer's approval share one read.
export const walletCardsKey = (): unknown[] => [`wallet`, `cards`, UNPERSISTED];
