import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { MintedProvider } from "@intentic/sandbox-contract/models/provider-specs";
import type { CliProxyClient } from "../../agent/providers/translator.js";
import type { EndpointCatalog } from "../../endpoints/endpoint-catalog.js";
import type { CursorStore } from "../../runtimes/cursor/accounts/cursor-credentials.js";
import type { DevinStore } from "../../runtimes/devin/accounts/devin-credentials.js";
import type { GeminiCatalog } from "../../runtimes/gemini/gemini-catalog.js";
import type { MintedStore } from "../../runtimes/minted/minted-credentials.js";
import type { LentCli } from "../../runtimes/vendor-cli/vendor-cli-slice.js";

/* THE SIGN-INS A SANDBOX LENDS ITS RUNNERS, AS THE STORES ITS OWN TURNS READ (2026-12-27). A runner is this same daemon with
   no accounts, and each loop plans a turn from the stores it finds: so cart-r4pe, on Gemini, was refused on "omen" with
   "Connect your Google sign-in" while seventeen Google accounts stood untouched at its parent. Teaching each loop about
   parents would leave the next one to forget. Instead the stores themselves are the parent's: composed once (`lent`,
   parent-sign-ins.ts), they answer from this daemon's own files on a sandbox and from the parent on a runner, and nothing
   that plans a turn can tell which.
   What is listed here is what a runner may call, one call at a time, on its bearer (sign-ins.routes.ts), and nothing else
   of a store is: none connects, renames or removes an account. A key that does not rotate goes over as it is, held in
   memory for the turn; a refresh token and the translator's own credentials never do, so a subscription's requests
   go through the parent instead (model-relay.ts), and a vendor's program is handed one access token at a time
   (program-access.ts). A provider whose sign-in the sandbox keeps and that is missing here
   fails sign-ins.integration.test.ts, which plans a turn on every loop of every provider. */

/** An endpoint the parent's owner configured, as a runner may reach it: through the parent, which alone knows its address, key and headers. */
export interface LentEndpoint {
    readonly id: string;
    readonly protocol: EndpointConfig["protocol"];
    // The version path its own address ends in (`/v1`), empty for none: what a loop reads off a base URL.
    readonly version: string;
    // The vendor whose own API it is, which its address says at home and the parent's door does not. Absent from an older parent.
    readonly vendor?: string;
}

export interface LentStores extends Readonly<Record<MintedProvider, Pick<MintedStore, "credentials" | "list">>> {
    readonly translator: Pick<CliProxyClient, "accounts" | "contextWindow" | "models" | "planModels" | "refusedModels" | "retiredModels">;
    readonly gemini: GeminiCatalog;
    readonly cursor: Pick<CursorStore, "credentials" | "list" | "read">;
    readonly devin: Pick<DevinStore, "credentials" | "list" | "read" | "refused">;
    readonly grokBuild: LentCli;
    readonly endpoints: { readonly list: () => Promise<readonly LentEndpoint[]> };
    readonly endpointModels: Pick<EndpointCatalog, "models">;
    // Which of a provider's accounts a turn naming none runs on (accounts/placement.ts unnamedPlacement): the parent's to say,
    // since the readings, the refusals and the turns already on each account are its own.
    readonly placement: {
        readonly unnamed: (provider: AgentProvider, accounts: readonly string[], model: string | null, conversationId: string | null) => Promise<string | undefined>;
    };
}

export type LentStore = keyof LentStores;
// The stores of a program that signs in from a home at the parent (agent-catalog.ts signInKeptBy `lending-program`).
export type LentProgram = "grokBuild";

// Complete by its type: a call added to a store above that is not listed here does not compile.
export const LENT_CALLS: { readonly [S in LentStore]: Readonly<Record<keyof LentStores[S], true>> } = {
    translator: { accounts: true, contextWindow: true, models: true, planModels: true, refusedModels: true, retiredModels: true },
    gemini: { models: true, live: true },
    cursor: { credentials: true, list: true, read: true },
    devin: { credentials: true, list: true, read: true, refused: true },
    grokBuild: { access: true, accounts: true, list: true, models: true, read: true },
    meta: { credentials: true, list: true },
    zai: { credentials: true, list: true },
    endpoints: { list: true },
    endpointModels: { models: true },
    placement: { unnamed: true },
};
