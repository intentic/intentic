import { join } from "node:path";
import { readSvmPayment } from "@intentic/sandbox-contract/protocol/solana/x402-svm-chain";
import { readAuthorizationUsed } from "@intentic/sandbox-contract/x402";
import type { CompositionCore } from "../composition.js";
import { defineSlice } from "../seams/slice.js";
import { fileWalletLedger, walletLedgerDocument, type WalletLedgerStore } from "./wallet-ledger.js";
import { createWalletReconciler, type WalletReconciler } from "./wallet-reconcile.js";
import { createWalletSigner, type WalletSigner } from "./wallet-signer.js";

export interface WalletSlice {
    // Wallet's payment record, one row per attempt reaching policy, opened before and settled after the answer.
    readonly walletLedger: WalletLedgerStore;
    // The platform's signer: its view of the wallet (cached briefly), signatures, and what became of them.
    readonly walletSigner: WalletSigner;
    // Closes the ledger's open rows by the platform's word or the chain's, on demand and while any stays open.
    readonly walletReconcile: WalletReconciler;
}

export const walletSlice = defineSlice<WalletSlice>({
    build: ({ workspace, config, logger, whole }: Pick<CompositionCore, "workspace" | "config" | "logger" | "whole">) => {
        const walletLedger = fileWalletLedger(join(workspace.root, walletLedgerDocument.path));
        const walletSigner = createWalletSigner(config);
        const walletReconcile = createWalletReconciler(
            {
                ledger: walletLedger,
                payments: walletSigner.payments,
                authorizationUsed: (network, from, nonce) => readAuthorizationUsed(network, from, nonce),
                svmPayment: (network, query) => readSvmPayment(network, query),
                audit: (event) => whole().audit.record(event),
                warn: (error) => logger.warn({ err: error }, "wallet: reconciling open payments failed; the next pass tries again"),
            },
        );
        return { walletLedger, walletSigner, walletReconcile };
    },
    stop: ({ walletReconcile }) => walletReconcile.stop(),
});
