import { endpointIdOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { type ModelKind, makes } from "@intentic/sandbox-contract/models/endpoints/model-kinds";
import { keyNamedByDefault, keyProviderFor } from "@intentic/sandbox-contract/models/key-providers";
import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Services } from "../../composition.js";
import { endpointConfigOf } from "../local-model.js";

// A model on one of the sandbox's connections that the daemon asks itself, for work no agent loop does: speaking,
// hearing and drawing (a decision model's ask is agent/run/sealed/sealed-decision.ts). What a setting or a setup names
// is a provider id and a model id; this is where they are asked, read afresh each time, since a card can go between.

export interface ConnectedModelAt {
    // The card's id, which the catalog and the spend are filed under.
    readonly id: string;
    // The connection as its owner reads it: the vendor's name while a key kept the one it arrived with, else the card's.
    readonly label: string;
    readonly config: EndpointConfig;
}

export type ConnectedModelDeps = Pick<Services, "capabilities" | "endpointModels">;

const labelOf = (id: string, config: EndpointConfig): string => {
    const vendor = keyProviderFor(config.baseUrl);
    return vendor !== undefined && keyNamedByDefault(id, vendor.id) ? vendor.label : id;
};

/** Where a connection's models are asked; undefined for a provider that is no connection of this sandbox, or no longer. */
export const connectedModelAt = async ({ capabilities }: Pick<ConnectedModelDeps, "capabilities">, provider: string): Promise<ConnectedModelAt | undefined> => {
    const id = endpointIdOf(provider);
    const capability = id === undefined ? undefined : await capabilities.get(id);
    const config = capability === undefined ? undefined : endpointConfigOf(capability);
    // Anthropic's API is chat alone: nothing on it speaks, hears or draws at an address of its own.
    return id === undefined || config === undefined || config.protocol === "anthropic" ? undefined : { id, label: labelOf(id, config), config };
};

/** Whether the connection lists `model` as one that gives back `kind`; a list that can't be read has no such model. */
export const connectionLists = async ({ endpointModels }: Pick<ConnectedModelDeps, "endpointModels">, at: ConnectedModelAt, model: string, kind: ModelKind): Promise<boolean> => {
    // allow(silent-catch): a connection that can't say what it serves is one that can't be promised to serve this.
    const catalog = await endpointModels.models(at.id, at.config).catch(() => undefined);
    return [...(catalog?.models ?? []), ...(catalog?.others ?? [])].some((row) => row.id === model && makes(row, kind));
};
