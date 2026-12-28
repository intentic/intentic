import { ENDPOINT_SOURCE } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { ModelEndpoint } from "../../endpoints/model-endpoints.js";
import { opt } from "../../opt.js";
import type { LentStores } from "./lent-stores.js";
import type { ModelRelay } from "./model-relay.js";
import { lent, type ParentSignIns } from "./parent-sign-ins.js";

/**
 * The parent's model endpoints as a loop on this runner reaches them: through the relay, which stands in for each one's
 * address and key, so an endpoint on the parent's own machine or network serves a turn here too. None on a sandbox.
 */
export const parentEndpoints = (deps: {
    readonly parent: () => ParentSignIns | undefined;
    readonly relay: Pick<ModelRelay, "baseUrlFor">;
    readonly token: string;
}): (() => Promise<readonly ModelEndpoint[]>) => {
    const none: LentStores["endpoints"] = { list: async () => [] };
    const lentList = lent("endpoints", none, deps.parent);
    return async () => {
        if (deps.parent() === undefined) {
            return [];
        }
        const endpoints = await lentList.list();
        return await Promise.all(
            endpoints.map(async ({ id, protocol, version, vendor }): Promise<ModelEndpoint> => {
                const base = (await deps.relay.baseUrlFor(`${ENDPOINT_SOURCE}:${id}`)) ?? "";
                return { id, config: { baseUrl: `${base}${version}`, protocol, apiKey: deps.token }, managed: false, ...opt("vendor", vendor) };
            }),
        );
    };
};
