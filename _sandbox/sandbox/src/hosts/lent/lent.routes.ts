import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { deviceFeatures, HOST_NATIVE_ENVIRONMENT, parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import type { Context } from "hono";
import type { AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { refreshGpuDevice } from "../gpu/gpu-state.js";
import type { HostHub } from "../host-peer.js";
import { type LentDeps, type LentDevice, lentCapabilities } from "./lent-capabilities.js";

/* `GET /host-capabilities`, for the `host-capabilities` CLI (bin/host-capabilities): what the owner's computers lend this
   sandbox now, and how to ask for what they do not (lent-capabilities.ts). */

export type LentDoorServices = Pick<Services, "hostHub" | "capabilities" | "gpuPause">;

/** The connections the hub knows, then each device card never connected, as the listing reads them. */
const lentDevicesOf = (hub: HostHub, cards: readonly Capability[]): LentDevice[] => {
    const configs = new Map(cards.flatMap((card) => (card.kind === "device" ? [[card.id, card.config] as const] : [])));
    const connections = Map.groupBy(hub.known(), (key) => parseHostConnection(key).card);
    const connected: LentDevice[] = [];
    for (const [card, keys] of connections) {
        const environments = keys.map((key) => parseHostConnection(key).environment);
        const native = keys[environments.indexOf(HOST_NATIVE_ENVIRONMENT)];
        const state = native === undefined ? undefined : hub.state(native);
        connected.push({
            device: card,
            environments,
            online: native !== undefined && hub.online(native),
            lastSeen: state?.lastSeen,
            observedAt: state?.facts?.featuresAt,
            machineId: state?.facts?.machineId,
            features: deviceFeatures(state?.facts),
            config: configs.get(card),
        });
        configs.delete(card);
    }
    const unconnected = [...configs].map(([device, config]) => ({ device, config, online: false, features: [] }));
    return [...connected, ...unconnected];
};

const depsOf = async (services: LentDoorServices): Promise<LentDeps> => {
    const [cards, paused, detected] = await Promise.all([services.capabilities.list(), services.gpuPause.reason(), refreshGpuDevice()]);
    const docker = cards.find((card) => card.kind === "docker");
    const flag = process.env["SANDBOX_GPU"];
    return {
        gpuHere: () => detected,
        gpuRequested: flag === "all" || docker?.config?.gpu === "on",
        gpuPaused: paused,
        gpuUnsupported: flag === "unsupported",
        hostLabel: () => process.env["HOST_LABEL"],
        devices: async () => lentDevicesOf(services.hostHub, cards),
    };
};

export const lentRawRoutes = defineRawRoutes((services: LentDoorServices) => ({
    "GET /host-capabilities": async (c: Context<AppEnv>): Promise<Response> =>
        c.json({ capabilities: await lentCapabilities(await depsOf(services)) }),
}));
