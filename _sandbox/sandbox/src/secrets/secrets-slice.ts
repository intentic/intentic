import { withoutHubEntries } from "@intentic/sandbox-contract/schemas/connection-hub";
import type { KeyringCopies } from "./device/keyring-stores.js";
import { join } from "node:path";
import type { SecretHostGuard } from "@intentic/sandbox-contract/schemas/secrets";
import type { Logger } from "pino";
import type { SecretVault } from "../capabilities/credentials/secret-vault.js";
import type { CardDeps } from "../guard/card-offers.js";
import type { HoldDeps } from "../guard/held-asks.js";
import type { HostHub } from "../hosts/host-peer.js";
import type { ConversationGrants } from "../roles/conversation-grants.js";
import type { WorkspacePaths } from "../workspace/workspace.js";
import { createDeviceSecrets, type DeviceSecretsService } from "./device/device-secrets.js";
import type { SandboxKeyringKeys } from "./device/keyring-keys.js";
import type { KeyringLink } from "./device/keyring-link.js";
import { createKeyringNeeds, fileKeyringNeeds, type KeyringNeeds, keyringNeedsDocument } from "./device/keyring-needs.js";
import { createKeyringParts } from "./device/keyring-parts.js";
import type { KeyringSync } from "./device/keyring-sync.js";
import type { AuthSlice } from "../auth/auth-slice.js";
import type { GuardrailsService } from "../guardrails/guardrails-service.js";
import { createProgramGuardGate, type ProgramGuardGate } from "./gates/program-guard-gate.js";
import { fileSecretProgramGuards, type ProgramGuard, type SecretProgramGuardsStore, secretProgramGuardsDocument } from "./guards/program-guards.js";
import { createCredentialGate, type CredentialGate } from "./gates/credential-gate.js";
import {
    type ConversationAccountReachOf,
    type ConversationReachOf,
    type CredentialReachDeps,
    createConversationAccountReach,
    createConversationCeiling,
    createConversationReach,
    type ConversationCeilingOf,
} from "./credential-reach.js";
import { type CredentialGatesStore, fileCredentialGates } from "./credential-gates.js";
import { type CredentialGrants, credentialReleasesDocument, fileCredentialGrants } from "./credential-grants.js";
import { createHostGuardGate, type HostGuardGate } from "./gates/host-guard-gate.js";
import {
    addGuardHosts,
    effectiveHostGuards,
    fileSecretHostGuards,
    type SecretHostGuardsStore,
    secretHostGuardsDocument,
} from "./guards/host-guards.js";
import { type SecretRegistry, secretRegistryOf } from "./secret-registry.js";
import { fileSandboxSecrets, notifyingSandboxSecrets, type SandboxSecrets, sandboxSecretsDocument } from "./sandbox-secrets.js";
import { type CardSecrets, createCardSecrets } from "./cards/card-secrets.js";
import { fileSecretUses, secretUsesDocument, type SecretUsesStore } from "./secret-uses.js";
import { fileSecretMarks, type SecretMarks, secretMarksDocument } from "./marks/secret-marks.js";
import { fileStackGrants, stackGrantsDocument, type StackGrantsStore } from "./stack-grants/stack-grants.js";
import { fileSecretNotes, secretNotesDocument, type SecretNotesStore } from "./notes/secret-notes.js";

// Secret references, their uses, the named-approver gates on spending them, and the hosts each may be sent to.
export interface SecretsSlice {
    // Every credential under a stable name; read by the agent's masking and the exits resolving a reference back.
    readonly secretRegistry: SecretRegistry;
    // Use ledger those exits feed, one row per resolved reference, joined onto the secrets inventory as last-used.
    readonly secretUses: SecretUsesStore;
    // Which credentials need a person's click: policy is owner-written, releases kept in the auth root, gate the shared
    // consult.
    readonly credentialGates: CredentialGatesStore;
    readonly credentialGrants: CredentialGrants;
    readonly credentialGate: CredentialGate;
    // What a conversation may spend as the people it works for may: read by the turn's preflight and by the gate, so
    // a capability outside it is neither mounted nor spent (credential-reach.ts).
    readonly credentialReach: ConversationReachOf;
    // Which AI accounts a conversation may run on as the people it works for may: read by the turn's planning, so a turn
    // never runs on an account outside it (agent/run/decide/account-reach.ts).
    readonly accountReach: ConversationAccountReachOf;
    // The most a conversation's tools may be, from the same chain (access/principal-chain.ts): the turn's premise caps
    // its role's shelves with it, after conversation grants, so neither lifts a shelf the chain withholds.
    readonly toolCeiling: ConversationCeilingOf;
    // Secrets a person keeps: pasted into a need's card, or added on the Secrets view.
    readonly sandboxSecrets: SandboxSecrets;
    // (2026-12-21) A live purchase card's details, in memory only, listed in the registry beside the sandbox's own and
    // released only to the merchant's page (cards/card-secrets.ts).
    readonly cardSecrets: CardSecrets;
    // (2026-11-25) Which of them each managed stack may receive, by the owner's grant (stack-grants/stack-grants.ts), and the keyed
    // marks that tell a value changed without saying it (marks/secret-marks.ts): what a managed deploy reads
    // (hosts/stacks/managed-deploy.ts), both in the auth root.
    readonly stackGrants: StackGrantsStore;
    readonly secretMarks: SecretMarks;
    // (2026-12-16) The group a person or an agent filed each inventory entry under, and how each came to be here
    // (notes/secret-notes.ts): what the Secrets page groups by beside what the sandbox works out itself.
    readonly secretNotes: SecretNotesStore;
    // A secret was stored or removed here, by any door: open needs check now (2026-10-20). Answers the unsubscribe.
    readonly onSecretsChanged: (listener: () => void) => () => void;
    readonly secretsChanged: () => void;
    // Each secret's host guard, the second half of its approval beside the named approvers: the owner's settings,
    // stored beside the gate policy, and the guards in force once a connector's own hosts are laid under them.
    readonly secretHostGuards: SecretHostGuardsStore;
    readonly hostGuards: HostGuardReader;
    // (2026-12-02) The guards as a turn that took in nothing from outside meets them, each read as off where the
    // guardrails' `secrets.newHost` allows its secret anywhere: what the judge's facts and the compliance report read. The
    // gate and the credential gateway weigh `hostGuards` against the guardrails themselves, per use, outside content
    // included.
    readonly hostGuardsInForce: HostGuardReader;
    // The check every exit makes before a host-guarded value leaves, sharing the gate's card seams.
    readonly hostGuardGate: HostGuardGate;
    // The keyrings on the owner's computers (device/): the link that reads the pointers each shares here and asks for a
    // value one use at a time, the sync mailbox between them, this sandbox's own keyring keys, and the device-held names
    // as the exits, the gates and the inventory read them.
    readonly keyringLink: KeyringLink;
    // The `copy` entries the keyrings share here, name to value: what the registry resolves, and the connections hub
    // (hub/) reads its own entries from.
    readonly keyringCopies: KeyringCopies;
    readonly keyringSync: KeyringSync;
    readonly sandboxKeyringKeys: SandboxKeyringKeys;
    readonly deviceSecrets: DeviceSecretsService;
    // An agent's need, by the place a credential is for, asked of the keyrings, and every need this sandbox raised.
    readonly keyringNeeds: KeyringNeeds;
    // Each sandbox-held secret's program guard, the host guard's counterpart for typing into a window or a phone app:
    // the owner's settings, the list a typing reads (empty when unset), and the card that widens one.
    readonly secretProgramGuards: SecretProgramGuardsStore;
    readonly programGuardFor: (name: string) => Promise<ProgramGuard>;
    readonly programGuardGate: ProgramGuardGate;
}

export interface SecretsDeps {
    readonly workspace: WorkspacePaths;
    // The AI-provider credential root; the approval policy sits beside the vault it guards, off the agent-editable config.
    readonly authRoot: string;
    // The capabilities' credential vault, the one the registry names every secret out of.
    readonly secretVault: SecretVault;
    // How a gate parks a turn on a release card and says so.
    readonly cards: CardDeps;
    // Where a card whose caller stopped waiting is held for the turn's close (guard/held-asks.ts).
    readonly hold: HoldDeps;
    // Hears the conversation whose releases a card answer or a take-back changed, so the Allowed list reads again.
    readonly releasesChanged?: (conversationId: string) => void;
    // Where a host guard card's "anywhere in this conversation" is kept, and read at every later use.
    readonly conversationGrants: Pick<ConversationGrants, "of" | "add">;
    // The hosts each connected capability's connector declares for its credential (host-guards.ts connectorHostDefaults).
    readonly connectorHosts: () => Promise<ReadonlyMap<string, readonly string[]>>;
    readonly connectorHostMetadata?: () => Promise<ReadonlyMap<string, readonly string[]>>;
    // Who may loosen a guard on a card the agent raised, and the one person no reach ever limits.
    readonly ownerEmail: () => Promise<string | undefined>;
    // The owner's guardrails, for `secrets.newHost`: what a guarded secret going off its list comes to. Composed after this
    // slice, so read at each call.
    readonly guardrails: Pick<GuardrailsService, "rule">;
    // The roster each member's reach is written on, and the conversation records that name who a conversation works for.
    readonly members: CredentialReachDeps["members"];
    readonly conversationEntry: CredentialReachDeps["entry"];
    // The services a conversation's runs act as, the access profiles that bound them, a bound organisation's ceiling,
    // and who connected each AI account (access/principal-chain.ts); absent in a composition that has none, where a
    // service named reaches nothing and nobody's own accounts widen their row.
    readonly principals?: Pick<CredentialReachDeps, "services" | "profiles" | "org" | "connectors" | "roles">;
    // Where a release that could not be kept is said; the release itself still holds for this process.
    readonly warn: (message: string, error: unknown) => void;
    // The owner's computers, for their keyrings: the hub is composed after this slice, so it is read at each call.
    readonly deviceHub: () => Pick<HostHub, "connected" | "client" | "state">;
    // This sandbox's public address, which every keyring grant names.
    readonly publicUrl: () => string;
    readonly logger: Pick<Logger, "warn">;
}

// Who a conversation can act for, as the auth slice keeps them: the owner, the roster, the services and the access
// profiles, with a bound organisation's ceiling over all of them and the AI accounts each person connected
// (access/principal-chain.ts).
// `roles`, the cards, name a role's limits by the card's label, which is why composition opens that store before this slice.
export const principalsOfAuth = (
    auth: Pick<AuthSlice, "ownerEmail" | "members" | "services" | "accessProfiles" | "accountConnectors">,
    org: NonNullable<CredentialReachDeps["org"]>,
    roles?: CredentialReachDeps["roles"],
): Pick<SecretsDeps, "ownerEmail" | "members" | "principals"> => ({
    ownerEmail: auth.ownerEmail,
    members: auth.members,
    principals: { services: auth.services, profiles: auth.accessProfiles, org, connectors: auth.accountConnectors, roles },
});

// Every guard, read fresh at each call.
export interface HostGuardReader {
    (): Promise<readonly SecretHostGuard[]>;
    // Guard facts from the unhydrated capability manifest, never the credential vault.
    readonly metadata?: () => Promise<readonly SecretHostGuard[]>;
}

/** The guards with the owner's guardrails laid over them: one whose secret `secrets.newHost` allows anywhere reads as off, its list kept. */
export const guardsUnderGuardrails = (guardrails: Pick<GuardrailsService, "rule">, guards: readonly SecretHostGuard[]): readonly SecretHostGuard[] =>
    guards.map((guard) => (guard.guard && guardrails.rule("secrets.newHost", { item: guard.subject }).rule === "allow" ? { ...guard, guard: false } : guard));

// The same reads with the owner's guardrails laid over them.
const underGuardrails = (guardrails: Pick<GuardrailsService, "rule">, guards: HostGuardReader): HostGuardReader => {
    const read = async (from: () => Promise<readonly SecretHostGuard[]>): Promise<readonly SecretHostGuard[]> =>
        guardsUnderGuardrails(guardrails, await from());
    const metadata = guards.metadata;
    return Object.assign(async () => await read(guards), metadata === undefined ? {} : { metadata: async () => await read(metadata) });
};

// Read the owner settings afresh on both paths; only enforcement may hydrate connector credentials.
const hostGuardReaders = (
    secretHostGuards: Pick<SecretHostGuardsStore, "list">,
    connectorHosts: SecretsDeps["connectorHosts"],
    connectorHostMetadata: NonNullable<SecretsDeps["connectorHostMetadata"]>,
) => Object.assign(async (): Promise<readonly SecretHostGuard[]> => {
        const [stored, defaults] = await Promise.all([secretHostGuards.list(), connectorHosts()]);
        return effectiveHostGuards(stored, defaults);
    }, {
        metadata: async (): Promise<readonly SecretHostGuard[]> => {
            const [stored, defaults] = await Promise.all([secretHostGuards.list(), connectorHostMetadata()]);
            return effectiveHostGuards(stored, defaults);
        },
    });

// Each secret's host guard, the guardrails over all of them, and the gate every exit asks.
const hostGuardParts = (
    {
        authRoot,
        connectorHosts,
        connectorHostMetadata,
        conversationGrants,
        ownerEmail,
        guardrails,
        cards,
        hold,
    }: Pick<SecretsDeps, "authRoot" | "connectorHosts" | "conversationGrants" | "ownerEmail" | "guardrails" | "cards" | "hold"> &
        Required<Pick<SecretsDeps, "connectorHostMetadata">>,
    deviceSecrets: Pick<DeviceSecretsService, "guards">,
): Pick<SecretsSlice, "secretHostGuards" | "hostGuards" | "hostGuardsInForce" | "hostGuardGate"> => {
    const secretHostGuards = fileSecretHostGuards(join(authRoot, secretHostGuardsDocument.path));
    // Read fresh each call, like the registry: a guard the owner tightens mid-turn holds from the very next use.
    const hostGuards = hostGuardReaders(secretHostGuards, connectorHosts, connectorHostMetadata);
    const hostGuardsInForce = underGuardrails(guardrails, hostGuards);
    return {
        secretHostGuards,
        hostGuards,
        hostGuardsInForce,
        hostGuardGate: createHostGuardGate({
            // A device-held name's keyring hosts first: the owner's own guards are for what the sandbox holds, and the
            // guardrails reach only those, since a keyring's list is its computer's to change. As stored: the gate weighs
            // each against the guardrails per use, outside content included.
            guards: async () => [...(await deviceSecrets.guards()), ...(await hostGuards())],
            guardrails,
            ownerEmail,
            grants: {
                of: async (conversationId) => (await conversationGrants.of(conversationId))?.secrets ?? [],
                add: async (conversationId, names, by) => {
                    for (const name of names) {
                        await conversationGrants.add(conversationId, { subject: "secret", what: name }, by);
                    }
                },
            },
            widenHosts: (names, hosts) => addGuardHosts(secretHostGuards, hostGuards, names, hosts),
            ...cards,
            hold,
        }),
    };
};

// Builds the secrets slice.
export const createSecretsSlice = ({
    workspace,
    authRoot,
    secretVault,
    cards,
    hold,
    releasesChanged,
    conversationGrants,
    connectorHosts,
    connectorHostMetadata = async () => new Map(),
    ownerEmail,
    guardrails,
    members,
    conversationEntry,
    principals = {},
    warn,
    deviceHub,
    publicUrl,
    logger,
}: SecretsDeps): SecretsSlice => {
    const credentialGates = fileCredentialGates(join(authRoot, "credential-gates.json"));
    const keptReleases = fileCredentialGrants(join(authRoot, credentialReleasesDocument.path), (error) =>
        warn("credential releases: the stored releases could not be read or written", error),
    );
    const credentialGrants = releasesChanged === undefined ? keptReleases : notifyingCredentialGrants(keptReleases, releasesChanged);
    const secretsListeners = new Set<() => void>();
    const secretsChanged = (): void => {
        for (const listener of secretsListeners) {
            listener();
        }
    };
    const sandboxSecrets = notifyingSandboxSecrets(fileSandboxSecrets(join(authRoot, sandboxSecretsDocument.path)), secretsChanged);
    const chainDeps: CredentialReachDeps = { members, ownerEmail, entry: conversationEntry, ...principals };
    const credentialReach = createConversationReach(chainDeps);
    const accountReach = createConversationAccountReach(chainDeps);
    const toolCeiling = createConversationCeiling(chainDeps);
    const keyrings = createKeyringParts({ authRoot, hub: deviceHub, publicUrl, logger });
    const cardSecrets = createCardSecrets();
    // The sandbox's own secrets and the live cards' details as one store to the registry; a card's names never collide
    // with a person's in practice (CARD_<12 hex>_<field>), and where one did the card's would win, since it is the one
    // the agent was just told to type.
    const sandboxAndCards = { all: async () => ({ ...(await sandboxSecrets.all()), ...cardSecrets.values() }) };
    const secretRegistry = secretRegistryOf(secretVault, sandboxAndCards, {
        // A connections hub entry is the hub's to read (hub/), never a value an agent spends by name.
        copies: async () => withoutHubEntries(await keyrings.keyringCopies.all()),
        released: () => keyrings.releasedDeviceValues.all(),
    });
    const deviceSecrets = createDeviceSecrets({
        link: keyrings.keyringLink,
        sync: keyrings.keyringSync,
        released: keyrings.releasedDeviceValues,
        registry: secretRegistry,
        devices: () => keyrings.devices,
        logger,
    });
    const secretProgramGuards = fileSecretProgramGuards(join(authRoot, secretProgramGuardsDocument.path));
    return {
        ...hostGuardParts({ authRoot, connectorHosts, connectorHostMetadata, conversationGrants, ownerEmail, guardrails, cards, hold }, deviceSecrets),
        keyringLink: keyrings.keyringLink,
        keyringCopies: keyrings.keyringCopies,
        keyringSync: keyrings.keyringSync,
        sandboxKeyringKeys: keyrings.keyringKeys,
        deviceSecrets,
        keyringNeeds: createKeyringNeeds({ link: keyrings.keyringLink, store: fileKeyringNeeds(join(authRoot, keyringNeedsDocument.path)), logger }),
        secretProgramGuards,
        programGuardFor: (name) => secretProgramGuards.guardFor(name),
        programGuardGate: createProgramGuardGate({ ownerEmail, ...cards, hold }),
        sandboxSecrets,
        cardSecrets,
        stackGrants: fileStackGrants(join(authRoot, stackGrantsDocument.path)),
        secretMarks: fileSecretMarks(join(authRoot, secretMarksDocument.path)),
        secretNotes: fileSecretNotes(join(authRoot, secretNotesDocument.path)),
        onSecretsChanged: (listener) => {
            secretsListeners.add(listener);
            return () => void secretsListeners.delete(listener);
        },
        secretsChanged,
        secretRegistry,
        secretUses: fileSecretUses(join(workspace.root, secretUsesDocument.path)),
        credentialGates,
        credentialGrants,
        credentialReach,
        accountReach,
        toolCeiling,
        // Grants must be one map: a release clicked at the shell exit must be the release the browser reads next turn.
        credentialGate: createCredentialGate({ gates: credentialGates, grants: credentialGrants, reach: credentialReach, ...cards, hold }),
    };
};

// Releases are kept by the secrets slice and read synchronously by the gates, so they are announced by wrapping the store
// rather than from inside it: every release, take-back and forgetting tells `changed` which conversation moved, so the
// list where a person takes a yes back moves with it. A take-back that found nothing is no news.
export const notifyingCredentialGrants = (grants: CredentialGrants, changed: (conversationId: string) => void): CredentialGrants => {
    const tell = (conversationId: string): void => {
        try {
            changed(conversationId);
        } catch {
            // allow(silent-catch): the announcement only refreshes a view; the release is already made or taken back, and its failure must not undo or fail that.
        }
    };
    return {
        ...grants,
        grant: (conversationId, subject, grant) => {
            grants.grant(conversationId, subject, grant);
            tell(conversationId);
        },
        revoke: (conversationId, subject) => {
            const revoked = grants.revoke(conversationId, subject);
            if (revoked) {
                tell(conversationId);
            }
            return revoked;
        },
        forget: (conversationId) => {
            const had = grants.all().some((release) => release.conversationId === conversationId);
            grants.forget(conversationId);
            if (had) {
                tell(conversationId);
            }
        },
    };
};
