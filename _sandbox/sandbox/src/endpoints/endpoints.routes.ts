import { endpointsContract } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { TRIAL_ENDPOINT_ID } from "@intentic/sandbox-contract/models/agent-catalog";
import { implement, ORPCError } from "@orpc/server";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { findHostServers } from "./host-servers.js";
import { type LargerWindowRefusal, makeLargerWindow } from "./larger-window.js";
import { localModelFit } from "./local-model-fit.js";
import { deleteLocalModelWeights, localModelPrefetch, localModelPrefetchStatus } from "./local-model-weights.js";
import { endpointConfigOf } from "./local-model.js";
import { createKeyBalances, type KeyBalances } from "./key-balance.js";
import { opt } from "../opt.js";

export type EndpointsRoutesDeps = Pick<Services, "capabilities" | "endpointModels" | "endpointToolCalls" | "trial" | "workspace">;

// How long a read waits on the platform before answering with the last known figures; a healthy platform answers well
// inside it, and a slow one must not hold the chat's account gate that awaits this read.
const TRIAL_READ_WAIT_MS = 3_000;

// Why a larger window was not made, as the route's error: each names what the owner does next.
const largerWindowError = (refusal: LargerWindowRefusal, model: string): ORPCError<string, unknown> => {
    switch (refusal.refused) {
        case "unknown-model":
            return new ORPCError("NOT_FOUND", { message: `This connection no longer lists ${model}.` });
        case "not-ollama":
            return new ORPCError("BAD_REQUEST", {
                message: `A copy with a larger window can only be made on Ollama. Change ${model}'s context size where its server runs.`,
            });
        case "not-offered":
            return new ORPCError("BAD_REQUEST", { message: `That window is not one ${model} can be given.` });
        case "failed":
            return new ORPCError("BAD_GATEWAY", { message: `Ollama did not make the copy: ${refusal.detail}` });
    }
};

// The picker catalog for one endpoint-minting capability; unlike the four fixed provider routes it resolves its subject
// first, so an id naming no capability is NOT_FOUND rather than an empty list.
export const createEndpointsRoutes = (services: EndpointsRoutesDeps, balances: KeyBalances = createKeyBalances()) => {
    const i = implement(endpointsContract).$context<OrpcContext>();
    // The endpoint an id names, with its config; NOT_FOUND for an id naming none.
    const endpointOf = async (id: string) => {
        const capability = await services.capabilities.get(id);
        const config = capability === undefined ? undefined : endpointConfigOf(capability);
        if (capability === undefined || config === undefined) {
            throw new ORPCError("NOT_FOUND", { message: "no endpoint with that id" });
        }
        return { id: capability.id, config };
    };
    return {
        models: i.models.handler(async ({ input }) => {
            const endpoint = await endpointOf(input.id);
            return services.endpointModels.models(endpoint.id, endpoint.config);
        }),
        // A vendor that tells its keys nothing answers without being asked (key-balance.ts).
        balance: i.balance.handler(async ({ input }) => {
            const endpoint = await endpointOf(input.id);
            return { ...opt("balance", await balances.read(endpoint.id, endpoint.config)) };
        }),
        // Verdicts reached in the background as the catalog lists each model (endpoint-tool-calls.ts).
        toolCalls: i.toolCalls.handler(async ({ input }) => services.endpointToolCalls.read((await endpointOf(input.id)).id)),
        // Only a model the server lists right now, with the reasoning profile its row carries, which the test honours.
        testToolCalls: i.testToolCalls.handler(async ({ input }) => {
            const endpoint = await endpointOf(input.id);
            if (endpoint.id === TRIAL_ENDPOINT_ID) {
                throw new ORPCError("BAD_REQUEST", { message: "The free trial is not tested: every request spends its allowance." });
            }
            const { models } = await services.endpointModels.models(endpoint.id, endpoint.config);
            const model = models.find((row) => row.id === input.model);
            if (model === undefined) {
                throw new ORPCError("NOT_FOUND", { message: `${endpoint.id} does not list ${input.model} right now.` });
            }
            if (model.helperOnly !== undefined) {
                throw new ORPCError("CONFLICT", { message: `${model.label} is kept to one-shot jobs already, so its tool calling is not tested.` });
            }
            return services.endpointToolCalls.test(endpoint.id, endpoint.config, model);
        }),
        // Re-probed on every read rather than cached, so the number reflects the message just sent; a probe that fails
        // or outlasts the wait falls back to the last known figures. No trial returns `available: false` with zeroes,
        // not a 404.
        trial: i.trial.handler(async () => {
            await services.trial.refresh({ withinMs: TRIAL_READ_WAIT_MS });
            const status = services.trial.status();
            if (!services.trial.available() || status === undefined) {
                return { available: false, allowance: 0, used: 0, remaining: 0, health: "unknown" as const };
            }
            return {
                available: true,
                allowance: status.allowance,
                used: status.used,
                remaining: status.remaining,
                health: status.health,
                resetsAt: status.resetsAt,
                ...(status.retryAt === undefined ? {} : { retryAt: status.retryAt }),
                ...(status.servedModel === undefined ? {} : { servedModel: status.servedModel }),
                ...opt("grace", status.grace),
            };
        }),
        // Measured per call, never cached: a reshape that changes the memory cap and a download that lands both change the
        // answer without anything here being told.
        localModelFit: i.localModelFit.handler(async () =>
            localModelFit(services.workspace.root, await localModelPrefetchStatus(services.workspace.root)),
        ),
        // The capability list rides along so a stop cannot cancel a transfer an added card is waiting on.
        localModelPrefetch: i.localModelPrefetch.handler(async ({ input }) =>
            localModelPrefetch(services.workspace.root, input.action, await services.capabilities.list()),
        ),
        // The capability list rides along for the same reason: weights a connection runs on are not this route's to take.
        localModelDelete: i.localModelDelete.handler(async ({ input }) => {
            const refused = await deleteLocalModelWeights(services.workspace.root, input.model, await services.capabilities.list());
            if (refused === "unknown-model") {
                throw new ORPCError("NOT_FOUND", { message: `${input.model} is not a model this sandbox downloads` });
            }
            if (refused === "in-use") {
                throw new ORPCError("CONFLICT", { message: "A local model connection still runs on these weights: remove it first." });
            }
            return localModelFit(services.workspace.root, await localModelPrefetchStatus(services.workspace.root));
        }),
        // The owner's press, and only that: it writes a model onto their server (larger-window.ts).
        largerWindow: i.largerWindow.handler(async ({ input }) => {
            const endpoint = await endpointOf(input.id);
            const made = await makeLargerWindow(services.endpointModels, { ...endpoint, model: input.model, tokens: input.tokens });
            if ("refused" in made) {
                throw largerWindowError(made, input.model);
            }
            return made;
        }),
        // Asked per call: a server started or stopped on the host is news nothing here is told.
        hostServers: i.hostServers.handler(async () => ({ servers: await findHostServers(await services.capabilities.list()) })),
    };
};
