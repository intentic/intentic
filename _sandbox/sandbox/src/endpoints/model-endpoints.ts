import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Services } from "../composition.js";
import { endpointConfigOf } from "./local-model.js";

// The model endpoints a turn may run on: the owner's own cards, and on a runner its parent's, which a loop reaches through
// the parent (runners/sign-ins/). A turn asks here rather than the cards, which a runner has none of.

export interface ModelEndpoint {
    readonly id: string;
    readonly config: EndpointConfig;
    // A model this daemon serves itself, which may have to be started before it answers.
    readonly managed: boolean;
}

export type ModelEndpointDeps = Pick<Services, "capabilities"> & Partial<Pick<Services, "parentEndpoints">>;

export const ownModelEndpoint = async ({ capabilities }: Pick<Services, "capabilities">, id: string): Promise<ModelEndpoint | undefined> => {
    const card = await capabilities.get(id);
    const config = card === undefined ? undefined : endpointConfigOf(card);
    return card === undefined || config === undefined ? undefined : { id, config, managed: card.kind === "localmodel" };
};

export const ownModelEndpoints = async ({ capabilities }: Pick<Services, "capabilities">): Promise<ModelEndpoint[]> =>
    (await capabilities.list()).flatMap((card) => {
        const config = endpointConfigOf(card);
        return config === undefined ? [] : [{ id: card.id, config, managed: card.kind === "localmodel" }];
    });

export const modelEndpoint = async (services: ModelEndpointDeps, id: string): Promise<ModelEndpoint | undefined> =>
    (await ownModelEndpoint(services, id)) ?? (await services.parentEndpoints?.())?.find((endpoint) => endpoint.id === id);

export const modelEndpoints = async (services: ModelEndpointDeps): Promise<readonly ModelEndpoint[]> => [
    ...(await ownModelEndpoints(services)),
    ...((await services.parentEndpoints?.()) ?? []),
];
