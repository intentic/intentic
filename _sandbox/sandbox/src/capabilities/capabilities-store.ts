import { type Capability, CapabilitySchema, type LocalModelConfig, type WalletConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { VAULTED } from "@intentic/sandbox-contract/policy/capability-secrets";
import { isJsonObject, mapValue, retireEntries, transform } from "../store/evolution/conversions.js";
import { defineDocument } from "../store/evolution/documents.js";
import type { IdListStore } from "../store/plain-files/id-list-file.js";
import { openIdList } from "../store/open-document.js";
import { stateRelPath } from "../state-paths.js";
import { opt } from "../opt.js";
import type { ResolvedContribution } from "./contributions.js";
import { partitionSecretValues, saidOf, vaultRowOf, withKeptAddress, withMarkers, withVaulted } from "./credentials/secret-fields.js";
import type { SecretVault } from "./credentials/secret-vault.js";

// Sandbox-owned manifest of active capabilities, readable/editable by the owner's shell (outside the file-route
// denylist).
// Credential values are vaulted out, not stored here; a bad entry is skipped, not fatal, preserved raw for a later
// build.
export type CapabilitiesStore = IdListStore<Capability>;

// A local model as stored before its GPU switch was retired: today's config plus the switch.
// A type rather than an interface, so it is a JsonObject (an interface carries no index signature).
type LocalModelWithGpu = {
    id: string;
    kind: "localmodel";
    config: LocalModelConfig & { gpu: unknown };
};

// A link card as stored before links went (the last entry of the history below).
type LinkWithPurpose = {
    id: string;
    kind: "link";
    config: { url: string; token: string; name?: string; sandboxId?: string; purpose: unknown };
};

type WalletWithBand = {
    id: string;
    kind: "wallet";
    config: WalletConfig & { autoApproveUnderUsd: unknown };
};

export const capabilitiesDocument = defineDocument({
    path: stateRelPath(".intentic/config/capabilities.json"),
    schema: CapabilitySchema,
    granularity: "entries",
    history: [
        // 2026-09-21: host became device, same config under a new name.
        mapValue("kind", { host: "device" }),
        // 2026-09-20: service and integration were withdrawn with no field-for-field successor (a CLI connector does the
        // job now). Removed, each recorded in the ledger; the tracked file's history keeps the entry whole.
        retireEntries(
            "retires a service or integration connection, withdrawn in favour of CLI connectors",
            (entry): entry is { kind: "service" | "integration" } =>
                isJsonObject(entry) && (entry["kind"] === "service" || entry["kind"] === "integration"),
        ),
        // 2026-10-07: a local model no longer has a GPU switch. Its CUDA build broke a rebuild once a year and outgrew what
        // a sandbox should compile; a GPU model is now a server on the host, reached as a model endpoint. Only the local
        // model's `gpu` goes: docker's own GPU option keeps the same key.
        transform(
            "drops a local model's GPU switch, retired in favour of a model server on the host",
            (entry): entry is LocalModelWithGpu =>
                entry["kind"] === "localmodel" && isJsonObject(entry["config"]) && Object.hasOwn(entry["config"], "gpu"),
            (entry) => {
                const { gpu: _retired, ...config } = entry.config;
                return { ...entry, config };
            },
        ),
        // 2026-11-11: accounts links were withdrawn (links.md): another of the owner's sandboxes no longer lends or copies
        // model accounts, so a link card saved only to borrow them reaches nothing. Retired; a task link loses the
        // `purpose` that told the two apart.
        retireEntries(
            "retires a link saved only to borrow model accounts, withdrawn in favour of the connections hub",
            (entry): entry is { kind: "link" } => isJsonObject(entry) && entry["kind"] === "link" && isJsonObject(entry["config"]) && entry["config"]["purpose"] === "accounts",
        ),
        transform(
            "drops a link's purpose, which only told an accounts link from a task link",
            (entry): entry is LinkWithPurpose => entry["kind"] === "link" && isJsonObject(entry["config"]) && Object.hasOwn(entry["config"], "purpose"),
            (entry) => {
                const { purpose: _retired, ...config } = entry.config;
                return { ...entry, config };
            },
        ),
        // 2026-11-17: the monorepo card was withdrawn. It only ran `intentic scaffold monorepo` once and reported whether
        // the folder existed, a template rather than a connection; the repo it made stays, and the CLI still scaffolds one.
        retireEntries(
            "retires a monorepo card, withdrawn as a one-shot scaffold rather than a connection",
            (entry): entry is { kind: "monorepo" } => isJsonObject(entry) && entry["kind"] === "monorepo",
        ),
        // 2026-11-17: self-hosting was withdrawn, and the DevOps card with it. It held no credential, only switched on the
        // intent and desired-state repos the deploy engine read; those repos stay on disk, and their `.env` secrets move
        // into the sandbox's own store at boot (secrets/desired-state-secrets.ts).
        retireEntries(
            "retires a DevOps card, withdrawn with self-hosting",
            (entry): entry is { kind: "devops" } => isJsonObject(entry) && entry["kind"] === "devops",
        ),
        // 2026-12-02: a wallet's auto-approve band went with the guardrails: which
        // payments go through unasked is the owner's guardrail for payments and its cap, kept off this agent-writable file.
        transform(
            "drops a wallet's auto-approve band, replaced by the payment cap in the owner's guardrails",
            (entry): entry is WalletWithBand =>
                entry["kind"] === "wallet" && isJsonObject(entry["config"]) && Object.hasOwn(entry["config"], "autoApproveUnderUsd"),
            (entry) => {
                const { autoApproveUnderUsd: _retired, ...config } = entry.config;
                return { ...entry, config };
            },
        ),
        // 2026-12-22: links were withdrawn (links.md): every supported sandbox takes contacts, and a link between two that do
        // became one by itself since 2026-11-27. One still here reaches a sandbox that was never updated or answered since.
        retireEntries(
            "retires a linked sandbox's card, withdrawn in favour of contacts",
            (entry): entry is { kind: "link" } => isJsonObject(entry) && entry["kind"] === "link",
        ),
    ],
});

// JSON file store on the shared id-list store (store/plain-files/id-list-file.ts): per-entry validation, skipped entries reported,
// and writes that preserve what this build can't read.
export const fileCapabilitiesStore = (path: string, onInvalid?: (id: string, reason: string) => void): CapabilitiesStore =>
    openIdList(capabilitiesDocument, path, onInvalid);

// A credential the tracked manifest held in clear, by the connection's id and what each was (`saidOf`): said to the owner,
// since the repository's history keeps it whatever is moved now.
export interface ExposedCredential {
    readonly id: string;
    readonly held: readonly string[];
}

export interface VaultingEvents {
    readonly onUnvaultable?: (id: string, fields: readonly string[]) => void;
    // Told between the vault's write and the manifest's: a sweep cut there is told of again rather than never.
    readonly onExposed?: (exposed: ExposedCredential) => Promise<void>;
}

// The one way an entry is written in two halves, the vault's first: cut in between, the manifest still holds what it held.
const storeSplit = async (
    inner: CapabilitiesStore,
    vault: SecretVault,
    connectors: ReadonlyMap<string, ResolvedContribution>,
    capability: Capability,
    { onUnvaultable, onVaulted }: Pick<VaultingEvents, "onUnvaultable"> & { readonly onVaulted?: () => Promise<void> },
): Promise<void> => {
    const stored = await vault.get(capability.id);
    // An unrehydrated read's address comes without its key, as a field of it comes as the marker.
    const entry = withKeptAddress(capability, stored);
    const { values, unvaultable } = partitionSecretValues(entry, connectors);
    if (unvaultable.length > 0) {
        onUnvaultable?.(entry.id, unvaultable);
    }
    // A write from an unrehydrated read would vault the marker over the real value; stored wins over the marker.
    const merged = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value === VAULTED ? (stored[key] ?? value) : value]));
    await vault.set(entry.id, vaultRowOf(entry.kind, merged));
    await onVaulted?.();
    await inner.upsert(withMarkers(entry, merged));
};

// Decorator, not a file-store change: the manifest keeps a connection's shape, the vault keeps its credential values.
// Reads rehydrate so every caller gets a whole Capability; writes go to the vault first, orphaning at worst.
export const withSecretVault = (
    inner: CapabilitiesStore,
    vault: SecretVault,
    connectors: () => Promise<ReadonlyMap<string, ResolvedContribution>>,
    onUnvaultable?: VaultingEvents["onUnvaultable"],
): CapabilitiesStore => {
    return {
        list: async () => {
            const [entries, resolved] = await Promise.all([inner.list(), vault.all()]);
            return entries.map((entry) => withVaulted(entry, resolved[entry.id] ?? {}));
        },
        get: async (id) => {
            const entry = await inner.get(id);
            return entry === undefined ? undefined : withVaulted(entry, await vault.get(id));
        },
        upsert: async (capability) => storeSplit(inner, vault, await connectors(), capability, { ...opt("onUnvaultable", onUnvaultable) }),
        remove: async (id) => {
            const removed = await inner.remove(id);
            await vault.remove(id);
            return removed;
        },
    };
};

// Moves any raw credential an entry holds (pasted back, restored, or written by a build that did not know it for one) into
// the vault; writes nothing when every field is the marker.
export const vaultManifestSecrets = async (
    inner: CapabilitiesStore,
    vault: SecretVault,
    connectors: () => Promise<ReadonlyMap<string, ResolvedContribution>>,
    { onUnvaultable, onExposed }: VaultingEvents = {},
): Promise<readonly string[]> => {
    const resolved = await connectors();
    const moved: string[] = [];
    // Raw manifest, deliberately: the decorated read rehydrates, hiding whether an entry ever left the file.
    for (const entry of await inner.list()) {
        const { values } = partitionSecretValues(entry, resolved);
        const loose = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== VAULTED));
        if (Object.keys(loose).length === 0) {
            continue;
        }
        const held = saidOf(entry.kind, loose);
        // The vault is favored over the manifest; a value already in both means the vault's copy is what's in use.
        await storeSplit(inner, vault, resolved, withVaulted(entry, await vault.get(entry.id)), {
            ...opt("onUnvaultable", onUnvaultable),
            onVaulted: async () => (held.length === 0 ? undefined : onExposed?.({ id: entry.id, held })),
        });
        moved.push(entry.id);
    }
    return moved;
};
