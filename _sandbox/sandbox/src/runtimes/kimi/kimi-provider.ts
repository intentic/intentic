import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { Logger } from "pino";
import { type ProviderModule, translatorAccountEntries, translatorReady } from "../../agent/providers/provider-module.js";
import type { CliProxyClient } from "../../agent/providers/translator.js";
import type { Services } from "../../composition.js";
import { createTranslatorCatalog, type TranslatorCatalog } from "../../agent/models/translator-catalog.js";
import type { AcpConnections } from "../acp/acp-connection.js";
import { KIMI_CLI } from "../kimi-cli/kimi-cli.js";
import { type CliDoorDeps, cliAccountDoor } from "../vendor-cli/vendor-cli-door.js";
import { type CliParts, cliPacks, cliReady, cliSecretEntries, createCliParts } from "../vendor-cli/vendor-cli-slice.js";
import { cliAdapter, type CliTurnDeps } from "../vendor-cli/vendor-cli-turn.js";

// Kimi Code on two loops. Under Claude Code (the default) its credential is the translator's subscription OAuth and its
// catalog the translator's. On its own loop (`vendor`) it is Moonshot's Kimi Code CLI (runtimes/kimi-cli), signed in
// with the CLI's own device login, one CLI home per account: a separate connection from the translator's, which the
// account door holds and the connect card files under the CLI's loop.

const SEED_KIMI_MODELS: readonly Model[] = [
    { id: "kimi-k3.2-flash", label: "Kimi K3.2 Flash", efforts: ["low", "high", "max"] },
    { id: "kimi-k3", label: "Kimi K3", efforts: ["low", "high", "max"] },
    { id: "kimi-k3.1-pro", label: "Kimi K3.1 Pro", efforts: ["low", "high", "max"] },
    { id: "kimi-k3-256k", label: "Kimi K3 256K", efforts: ["low", "high", "max"] },
    { id: "kimi-k2.7-code", label: "Kimi K2.7 Code", efforts: ["low", "high"] },
    { id: "kimi-k2.7-code-highspeed", label: "Kimi K2.7 Code HighSpeed", efforts: ["low", "high"] },
];

export interface KimiSlice {
    // Kimi's model catalog: the translator's provider-scoped definitions, read through the management API.
    readonly kimiModels: TranslatorCatalog;
    // The Kimi CLI's accounts and the models the first one offers, for its own loop.
    readonly kimiCli: CliParts;
}

export const createKimiSlice = (input: {
    readonly cliProxy: CliProxyClient;
    readonly authRoot: string;
    readonly logger: Logger;
    readonly acpConnections: () => AcpConnections;
}): KimiSlice => ({
    kimiModels: createTranslatorCatalog(input.cliProxy, "kimi", SEED_KIMI_MODELS),
    kimiCli: createCliParts(KIMI_CLI, input),
});

type KimiCliAdapterDeps = CliTurnDeps & Pick<Services, "kimiCli">;

const KIMI_CLI_ADAPTER = cliAdapter<"kimi-cli", KimiCliAdapterDeps>({ ...KIMI_CLI, runtime: "kimi-cli" }, (services) => services.kimiCli);

// What the Kimi module reads: both catalogs, whether a translator is there to serve it, and the CLI door's seams.
export type KimiProviderDeps = KimiCliAdapterDeps & CliDoorDeps & Pick<Services, "config" | "kimiModels">;

export const kimiProvider: ProviderModule<KimiProviderDeps> = {
    id: "kimi",
    adapters: [KIMI_CLI_ADAPTER],
    // The account door is the CLI's: the translator's subscriptions have a door of their own (/translator).
    accounts: (services) => cliAccountDoor(KIMI_CLI, services.kimiCli.store, services.kimiCli.models, services),
    catalog: (services) => services.kimiModels.models(),
    // Either credential can serve some loop of Kimi's.
    ready: async (services, shared) => (await translatorReady("kimi")(services, shared)) || (await cliReady(services.kimiCli)),
    // The CLI is a pack an account on disk asks the owner's rebuild to bake.
    packs: (services) => cliPacks(KIMI_CLI, services.authRoot),
    secretEntries: async (services, shared) => [
        ...(await translatorAccountEntries("kimi", "Kimi Code")(services, shared)),
        ...(await cliSecretEntries(KIMI_CLI, services.kimiCli)),
    ],
};
