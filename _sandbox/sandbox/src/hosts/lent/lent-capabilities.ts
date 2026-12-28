import { REF_DEVICE } from "../remote/sensor-stream.js";
import { type DeviceConfig, type DeviceScopes, DeviceScopesSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { HOST_CAPABILITIES, type HostCapability, type LentCapability } from "@intentic/sandbox-contract/schemas/host-capabilities";
import { opt } from "../../opt.js";

/* WHAT THE OWNER'S COMPUTERS LEND THIS SANDBOX NOW (2026-12-02; schemas/host-capabilities.ts holds the rules). One row per
   capability and computer, from facts the daemon already holds: the connections the host hub knows and the device cards
   (so a computer never connected still lists, saying it is offline), each card's switches, each connection's advertised
   features, and whether the GPU is in this container. Nothing here asks a computer anything, so listing never wakes a
   laptop. `host-capabilities` prints it, and an agent asks the owner for a row that is `not-granted` with its `ask`. */

// A computer as the listing reads it.
export interface LentDevice {
    // The connection's key (`rog`, `rog/wsl:archlinux`), or a card never connected.
    readonly device: string;
    readonly online: boolean;
    readonly lastSeen?: number | undefined;
    readonly observedAt?: number | undefined;
    readonly machineId?: string | undefined;
    readonly environments?: readonly string[];
    // What its agent advertised (schemas/hosts.ts DeviceFeature); empty while it has never connected.
    readonly features: readonly string[];
    // Its card's config, the switches among it; undefined when the connection has no card.
    readonly config: Partial<DeviceConfig> | undefined;
}

export interface LentDeps {
    // Whether the GPU is in this container (hosts/gpu/gpu-state.ts gpuHere).
    readonly gpuHere: () => boolean;
    readonly gpuRequested?: boolean;
    readonly gpuPaused?: string | undefined;
    readonly gpuUnsupported?: boolean;
    // The computer this sandbox runs on, by the name its engine gives it (`HOST_LABEL`), when known.
    readonly hostLabel: () => string | undefined;
    readonly devices: () => Promise<readonly LentDevice[]>;
}

const GPU_ASK = 'capabilities request docker --set gpu=on --why "…"';

// A card switch, its schema default filled in where the card predates it (`screen` defaults on, the sensors off).
const switchOn = (config: LentDevice["config"], key: keyof DeviceScopes): boolean => {
    if (config === undefined) {
        return false;
    }
    const filled = DeviceScopesSchema.safeParse(config);
    return (filled.success ? filled.data[key] : config[key]) === "on";
};

const deviceRow = (capability: HostCapability, device: LentDevice): LentCapability => {
    const base = {
        ...opt("lastSeen", device.lastSeen),
        ...opt("observedAt", device.observedAt),
        ...opt("machineId", device.machineId),
        ...opt("environments", device.environments?.slice()),
        ...opt("ref", capability.endpoint && `${device.device}:${capability.endpoint}`),
        evidence: capability.feature === undefined ? ("card" as const) : ("device-feature" as const),
        capability: capability.id,
        label: capability.label,
        transport: capability.transport,
        device: device.device,
        use: capability.use,
    };
    const { consent } = capability;
    if (consent.where !== "device") {
        throw new Error(`${capability.id} is not lent by a computer's card`);
    }
    if (!device.online) {
        return { ...base, state: "offline", reason: `${device.device} is not connected now.` };
    }
    if (capability.feature !== undefined && !device.features.includes(capability.feature)) {
        return { ...base, state: "unsupported", reason: `The agent on ${device.device} is too old to lend this, or its computer has no way to; updating that agent may bring it.` };
    }
    if (switchOn(device.config, consent.switch)) {
        return { ...base, state: "lent", readiness: "unverified" };
    }
    return {
        ...base,
        state: "not-granted",
        reason: `"${consent.label}" is off on ${device.device}'s card.`,
        ask: `capabilities request ${device.device} --set ${consent.switch}=on --why "…"`,
    };
};

/** Every row, GPU first, then each computer's in the registry's order. */
export const lentCapabilities = async (deps: LentDeps): Promise<LentCapability[]> => {
    const rows: LentCapability[] = [];
    const devices = await deps.devices();
    for (const capability of HOST_CAPABILITIES) {
        if (capability.transport === "container") {
            const row: LentCapability = {
                observedAt: Date.now(),
                capability: capability.id,
                label: capability.label,
                transport: capability.transport,
                ...opt("device", deps.hostLabel()),
                state: "lent",
                use: capability.use,
            };
            if (deps.gpuPaused) {
                rows.push({ ...row, state: "unavailable", evidence: "runtime", readiness: "paused", reason: deps.gpuPaused });
            } else if (deps.gpuUnsupported) {
                rows.push({ ...row, state: "unsupported", evidence: "runtime", reason: "The host cannot supply a GPU to this sandbox." });
            } else if (deps.gpuHere()) {
                rows.push({ ...row, evidence: "device-node", readiness: "detected" });
            } else if (deps.gpuRequested) {
                rows.push({
                    ...row,
                    state: "unavailable",
                    readiness: "missing",
                    evidence: "device-node",
                    reason: "GPU access was requested but the sandbox has no usable device node.",
                });
            } else {
                rows.push({ ...row, state: "not-granted", evidence: "card", reason: "GPU access is off on the Docker card.", ask: GPU_ASK });
            }
            continue;
        }
        for (const device of devices) {
            if (REF_DEVICE.test(device.device)) {
                rows.push(deviceRow(capability, device));
            }
        }
    }
    return rows;
};
