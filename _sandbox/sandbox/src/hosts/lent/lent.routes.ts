import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { deviceFeatures, parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import type { Context } from "hono";
import type { AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { gpuHere } from "../gpu/gpu-state.js";
import type { HostHub } from "../host-peer.js";
import { type LentDeps, type LentDevice, lentCapabilities } from "./lent-capabilities.js";

/* `GET /host-capabilities`, for the `host-capabilities` CLI (bin/host-capabilities): what the owner's computers lend this
   sandbox now, and how to ask for what they do not (lent-capabilities.ts). */

export type LentDoorServices = Pick<Services, "hostHub" | "capabilities">;

/** The connections the hub knows, then each device card never connected, as the listing reads them. */
const lentDevicesOf = (hub: HostHub, cards: readonly Capability[]): LentDevice[] => {
    const configOf = (card: string) => {
        const found = cards.find((capability) => capability.kind === "device" && capability.id === card);
        return found?.kind === "device" ? found.config : undefined;
    };
    const known = hub.known();
    const connected = known.map((key) => ({
        device: key,
        online: hub.online(key),
        features: deviceFeatures(hub.state(key).facts),
        config: configOf(parseHostConnection(key).card),
    }));
    const seen = new Set(known.map((key) => parseHostConnection(key).card));
    const unconnected = cards
        .filter((capability) => capability.kind === "device" && !seen.has(capability.id))
        .map((capability) => ({ device: capability.id, online: false, features: [], config: configOf(capability.id) }));
    return [...connected, ...unconnected];
};

const depsOf = (services: LentDoorServices): LentDeps => ({
    gpuHere: () => gpuHere(),
    hostLabel: () => process.env["HOST_LABEL"],
    devices: async () => lentDevicesOf(services.hostHub, await services.capabilities.list()),
});

export const lentRawRoutes = defineRawRoutes((services: LentDoorServices) => ({
    "GET /host-capabilities": async (c: Context<AppEnv>): Promise<Response> => c.json({ capabilities: await lentCapabilities(depsOf(services)) }),
}));
