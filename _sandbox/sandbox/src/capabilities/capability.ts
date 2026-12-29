import type { CapabilityStatus } from "@intentic/sandbox-contract/schemas/capabilities";
import type { IntenticLine } from "@intentic/sandbox-contract/events/system-events";
import type { Services } from "../composition.js";
import type { ManagedProcesses } from "../processes/managed-processes.js";
import { fleetRelease, fleetWhoami } from "../sandboxes/fleet-client.js";
import { relayWalletEnsure } from "../wallet/wallet-signer.js";
import type { EndpointCatalog } from "../endpoints/endpoint-catalog.js";
import { syncEndpointCompat } from "../endpoints/endpoint-translator.js";
import type { HostHub, HostStore } from "../hosts/host-peer.js";
import type { WebExtHub, WebExtStore } from "../webext/webext-peer.js";
import type { PhoneHub, PhoneStore } from "../phones/phone-peer.js";
import type { PhoneWake } from "../phones/phone-wake.js";
import type { PhoneRules } from "../phones/rules/phone-rules.js";
import type { ResolvedContribution } from "./contributions.js";
import type { CapabilitiesStore } from "./capabilities-store.js";

// Narrow slice of the daemon a handler may touch, no agent/auth/sessions; closures wrap Services helpers.
// Shell work goes through terminalRun into job-capability-<id>.
export interface CapabilityCtx {
    readonly logger: Services["logger"];
    readonly workspace: Services["workspace"];
    readonly git: Services["git"];
    readonly files: Services["files"];
    readonly terminalRun: Services["terminalRun"];
    // Whether a checkout made here runs the clone's own hooks (git-checkout.ts).
    readonly repoHooksOff: Services["repoHooksOff"];
    // Tmux-riding managed processes (dockerd, local model servers), start/stop via the panel manager.
    readonly panels: ManagedProcesses;
    // Extension-declared background processes, supervised as daemon children (processes/service-processes.ts).
    readonly serviceProcesses: Services["serviceProcesses"];
    readonly capabilities: CapabilitiesStore;
    // User's own devices, passed whole: the hub is the live subject, the store's enrollment is the only status here.
    readonly hosts: HostStore;
    readonly hostHub: HostHub;
    // The keys those devices connect with again after a new install, which go where their card goes.
    readonly standingKeys: Services["standingKeys"];
    // What those devices used, which goes where their card goes too.
    readonly osUsage: Pick<Services["osUsage"], "rekey" | "forget">;
    // Tunnels to what those devices reach (`devices reach`): how a network disk is reached through one of them.
    readonly deviceTunnels: Services["deviceTunnels"];
    // Same pair for the user's browsers, same reason: hub is the live subject, store enrollment is the status.
    readonly webexts: WebExtStore;
    readonly webextHub: WebExtHub;
    // And for the user's phones, plus the wake channel and the rules a removed or renamed phone card takes with it.
    readonly phones: PhoneStore;
    readonly phoneHub: PhoneHub;
    readonly phoneWake: PhoneWake;
    readonly phoneRules: Pick<PhoneRules, "staysFor" | "rekey" | "forget">;
    // What a configured model API serves; the same catalog the picker and translator read, so a entry can't disagree
    // with it.
    readonly endpointModels: EndpointCatalog;
    // Rebuilds the translator's table once a local model's server serves (add time writes an empty model list).
    readonly syncEndpoints: () => Promise<void>;
    // Image-baked extensions dir; lets the cli handler build the connector registry without holding Services.
    readonly extensionsDir: string;
    // Where the owner's approvals of workspace extensions live, which that same registry reads.
    readonly historyRoot: string;
    // Create-or-fetch the owner's platform wallet for its address (wallet/wallet-signer.ts), the wallet
    // handler's whole platform reach, closure-wrapped so it stays testable. The caps are not this side's to send.
    readonly walletEnsure: (network: string) => Promise<{ readonly status: number; readonly body: string }>;
    // Whether a provisioning token still names an account, the `fleet` handler's whole platform reach. Closure-wrapped
    // for the same reason as the wallet's: a handler holds no Config and no platform address of its own.
    readonly fleetWhoami: (token: string) => Promise<{ readonly status: number; readonly body: string }>;
    // The token revoking itself, for one the editor minted for the card (its `tokenId`): what removing that card, or
    // replacing its token, does on the platform.
    readonly fleetRelease: (token: string) => Promise<{ readonly status: number; readonly body: string }>;
    // Spawns an ACP agent and initializes it, proving the command speaks ACP: the agent handler's apply and status. A
    // runtime of its own (runtimes/acp/acp-probe.ts), above capabilities/, so it arrives through Services.
    readonly probeAcpAgent: Services["probeAcpAgent"];
    readonly probePiAgent: Services["probePiAgent"];
    // Where an SSH private key goes instead of a file the agent reads: the ssh card's key and a git account's
    // (ssh-key-store.ts), signed with by the sandbox's ssh agent.
    readonly sshKeys: Services["sshKeys"];
    // An MCP server's sign-in upkeep: what its URL asks for, and a signed-in connection's bearer, renewed when due.
    readonly mcpSignIns: Pick<Services["mcpSignIns"], "check" | "bearer">;
}

// A capability kind's behavior: apply is idempotent and streams progress, status is a fast non-blocking probe.
// A kind with no remove can't be torn down.
// fragment: a code-versioned Dockerfile fragment this entry bakes in, deduped by exact content; must be self-contained.
// Several may return so two kinds needing the same privilege (vpn, exit: /dev/net/tun) share a byte-identical block.
// A capability's id is the agent's handle for it (skill file, env suffix, ssh alias, profile dir); rename is a
// migration.
// carry moves state apply can't re-derive; apply re-runs under the new name, unless reapply:false moves it in carry.
export interface CapabilityRename {
    // Why this kind's name can't change (one-per-sandbox entries, a repo named after it): remove and add instead.
    readonly refuse?: string;
    /** Moves the state the old name keyed, before the re-apply so a moved profile is in place for it. */
    readonly carry?: (ctx: CapabilityCtx, from: string, to: string, config: unknown) => Promise<void>;
    /** Re-runs apply under the new name; default true, false only when apply installs rather than writes. */
    readonly reapply?: boolean;
}

export interface CapabilityHandler {
    readonly fragment?: (config: unknown) => string | readonly string[] | undefined | Promise<string | readonly string[] | undefined>;
    readonly apply: (ctx: CapabilityCtx, id: string, config: unknown) => AsyncGenerator<IntenticLine>;
    readonly status: (ctx: CapabilityCtx, id: string, config: unknown) => Promise<CapabilityStatus>;
    readonly remove?: (ctx: CapabilityCtx, id: string, config: unknown) => Promise<void>;
    // Config key holding this kind's secret, absent if it has none; drives the /secrets inventory (reveal, setSecret).
    readonly secret?: (config: unknown, connectors: ReadonlyMap<string, ResolvedContribution>) => string | undefined;
    // Non-secret echo of a config for the list summary (e.g. an mcp token becomes hasToken); required, not optional.
    readonly echo: (config: unknown, connectors: ReadonlyMap<string, ResolvedContribution>) => Record<string, string | number | boolean>;
    // What a rename of this kind moves, or why not (CapabilityRename); required, the safe default differs per kind.
    readonly rename: CapabilityRename;
    // The config to store once apply has succeeded, for a kind whose install learns something the entry must keep (the
    // commit a plugin's branch resolved to); absent stores the config as applied.
    readonly installed?: (ctx: CapabilityCtx, id: string, config: unknown) => Promise<unknown>;
    // What tearing one connection of this kind down costs, in the kind's own terms, for the plan an owner reads before
    // removing the extension that supplied its card (extensions/extension-removal.ts); absent says it generically.
    readonly removal?: (config: unknown) => string;
}

// Builds the handler context from full Services, wrapping the platform calls as closures.
export const capabilityCtx = (services: Services): CapabilityCtx => {
    return {
        logger: services.logger,
        workspace: services.workspace,
        git: services.git,
        files: services.files,
        terminalRun: services.terminalRun,
        repoHooksOff: services.repoHooksOff,
        panels: services.processes,
        serviceProcesses: services.serviceProcesses,
        capabilities: services.capabilities,
        hosts: services.hosts,
        hostHub: services.hostHub,
        standingKeys: services.standingKeys,
        osUsage: services.osUsage,
        deviceTunnels: services.deviceTunnels,
        webexts: services.webexts,
        webextHub: services.webextHub,
        phones: services.phones,
        phoneHub: services.phoneHub,
        phoneWake: services.phoneWake,
        phoneRules: services.phoneRules,
        endpointModels: services.endpointModels,
        syncEndpoints: () => syncEndpointCompat(services),
        extensionsDir: services.config.extensionsDir,
        historyRoot: services.config.historyRoot,
        walletEnsure: (network) => relayWalletEnsure(services.config, network),
        fleetWhoami: (token) => fleetWhoami(services.config, token),
        fleetRelease: (token) => fleetRelease(services.config, token),
        probeAcpAgent: services.probeAcpAgent,
        probePiAgent: services.probePiAgent,
        sshKeys: services.sshKeys,
        mcpSignIns: services.mcpSignIns,
    };
};
