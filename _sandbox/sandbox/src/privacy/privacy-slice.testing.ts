import { randomBytes } from "node:crypto";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { DEFAULT_PRIVACY_SHIELD, type PrivacyImagePair, type PrivacyLedgerEntry, type PrivacyShieldPolicy } from "@intentic/sandbox-contract/schemas/privacy";
import type { JsonFile } from "../store/json-file.js";
import type { PrivacyImageArchive } from "./privacy-images.js";
import { createMasker, createMaskMemo, type Masker, type MaskMemo } from "./masker.js";
import type { PrivacyLedger } from "./privacy-ledger.js";
import type { PrivacyPolicyStore } from "./privacy-policy.js";
import { createPrivacyShield } from "./privacy-shield.js";
import type { PrivacySlice } from "./privacy-slice.js";
import { createPrivacyVault, type PrivacyVault, type VaultValue } from "./privacy-vault.js";
import type { LocalReaders } from "./readers.js";
import { sessionTokensFrom } from "./gateway/session-token.js";
import { createPrivacyLeakStore, EMPTY_LEAKS, type PrivacyLeakStore } from "./leaks/leak-store.js";

// The privacy shield as route suites stand it up (harness/route-services.testing.ts): the real shield, off by default as
// a fresh sandbox is, over an in-memory policy, log, vault and signing key, so a suite that stands it up touches no disk.
// Not part of the build.

// A document held in memory, as the file store would hold it after reading it.
const memoryFile = <T>(initial: T): JsonFile<T> => {
    let value = initial;
    return {
        read: async () => value,
        state: async () => ({ value, unreadable: false }),
        update: async (change) => {
            value = change(value);
            return value;
        },
    };
};

export const memoryPrivacyLeaks = (): PrivacyLeakStore => createPrivacyLeakStore(memoryFile(EMPTY_LEAKS()));

export const memoryPrivacyImages = (): PrivacyImageArchive => {
    const pairs = new Map<string, PrivacyImagePair>();
    return {
        keep: async (id, before, after) => void pairs.set(id, { at: new Date().toISOString(), before, after }),
        read: async (id) => pairs.get(id),
        expire: async () => 0,
    };
};

// A masker over a vault, under a policy that masks every kind unless told otherwise.
export const maskerOver = (vault: PrivacyVault, policy: Partial<PrivacyShieldPolicy> = {}, memo: MaskMemo = createMaskMemo()): Masker =>
    createMasker({ vault, policy: { ...DEFAULT_PRIVACY_SHIELD, ...policy }, memo });

export const memoryPrivacyLedger = (): PrivacyLedger & { readonly entries: PrivacyLedgerEntry[] } => {
    const entries: PrivacyLedgerEntry[] = [];
    return {
        entries,
        recent: async () => entries.toReversed(),
        record: async (entry) => {
            entries.push(entry);
        },
    };
};

// No reader installed, as on an image without the privacy pack.
export const noReaders: LocalReaders = {
    ocr: async () => false,
    readImage: async () => undefined,
    readPdf: async () => undefined,
    drawPdf: async () => undefined,
    readDocument: async () => undefined,
};

export interface PrivacyFakeOptions {
    readonly policy?: Partial<PrivacyShieldPolicy>;
    readonly capabilities?: () => Promise<readonly Capability[]>;
    readonly readers?: LocalReaders;
    readonly loopbackBase?: string;
    // A store of the suite's own instead of the in-memory policy: one that cannot be read, say.
    readonly policyStore?: PrivacyPolicyStore;
}

export const privacySliceFake = (
    options: PrivacyFakeOptions = {},
): PrivacySlice & { readonly privacyLedger: ReturnType<typeof memoryPrivacyLedger>; readonly vaultFile: JsonFile<VaultValue> } => {
    let policy: PrivacyShieldPolicy = { ...DEFAULT_PRIVACY_SHIELD, ...options.policy };
    const saved = new Set<() => void>();
    const ledger = memoryPrivacyLedger();
    const key = randomBytes(32);
    const vaultFile = memoryFile<VaultValue>({ next: {}, entries: [] });
    return {
        vaultFile,
        privacyLedger: ledger,
        privacyShield: createPrivacyShield({
            policyStore: options.policyStore ?? {
                get: async () => policy,
                set: async (next) => {
                    policy = next;
                    for (const listener of saved) {
                        listener();
                    }
                },
                onSet: (listener) => {
                    saved.add(listener);
                    return () => saved.delete(listener);
                },
            },
            vault: createPrivacyVault(vaultFile, "memory"),
            ledger,
            images: memoryPrivacyImages(),
            readers: options.readers ?? noReaders,
            tokens: sessionTokensFrom(async () => key),
            capabilities: options.capabilities ?? (async () => []),
            loopbackBase: () => options.loopbackBase ?? "http://127.0.0.1:9",
            recognizer: async () => undefined,
            recognizerInstalled: async () => false,
        }),
        privacyLeaks: memoryPrivacyLeaks(),
    };
};
