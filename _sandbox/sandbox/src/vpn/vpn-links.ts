import { rm } from "node:fs/promises";
import type { IntenticLine } from "@intentic/sandbox-contract/events/system-events";
import type { VpnConfig, VpnLink } from "@intentic/sandbox-contract/schemas/vpn";
import type { CapabilitiesStore } from "../capabilities/capabilities-store.js";
import { restoreTunnels, type TunnelEntry, tunnelEntries, tunnelUp } from "../tunnel/tunnel-links.js";
import { upSince } from "../tunnel/tunnel-state.js";
import { enableTcpMtuProbing } from "./tcp-mtu-probing.js";
import { SignInNeeded, type VpnDialOptions } from "./vpn-driver.js";
import { vpnDrivers } from "./vpn-drivers.js";
import { upMarkerPath, vpnDir } from "./vpn-paths.js";

// The one place the manifest (which VPNs exist) is joined to the machine (which are up); the capability card, CLI,
// apply handler and boot restore all go through these three functions.

export type VpnEntry = TunnelEntry<VpnConfig>;

// One configured VPN as the UI and the CLI see it: manifest intent plus whatever the OS reports right now.
export const vpnLink = async (entry: VpnEntry): Promise<VpnLink> => {
    const driver = vpnDrivers[entry.config.provider];
    const probe = await driver.probe(entry.id, entry.config);
    const gateway = driver.gateway(entry.config);
    return {
        id: entry.id,
        provider: entry.config.provider,
        state: probe.state,
        autoConnect: entry.config.autoConnect === "on",
        routes: [...(probe.routes ?? [])],
        // Only a connected link's resolvers are its own; /etc/resolv.conf is global, so a down tunnel gets none.
        dns: probe.state === "connected" ? [...(probe.dns ?? [])] : [],
        ...(gateway === undefined ? {} : { gateway }),
        ...(probe.interface === undefined ? {} : { interface: probe.interface }),
        ...(probe.address === undefined ? {} : { address: probe.address }),
        ...(probe.detail === undefined ? {} : { detail: probe.detail }),
        ...(probe.state === "connected" ? { since: await upSince(upMarkerPath(entry.id)) } : {}),
    };
};

// The owner's standing intent moved: a tunnel came up (its up marker written) or was taken down (removed). The keepalive
// (vpn-keepalive.ts) hears it, so it watches only while some tunnel is wanted up.
const intentListeners = new Set<() => void>();
export const onVpnIntent = (listener: () => void): (() => void) => {
    intentListeners.add(listener);
    return () => {
        intentListeners.delete(listener);
    };
};
const intentMoved = (): void => {
    for (const listener of intentListeners) {
        listener();
    }
};

// Every configured VPN with its live state, probed concurrently.
export const vpnLinks = async (capabilities: CapabilitiesStore): Promise<VpnLink[]> =>
    Promise.all(tunnelEntries(await capabilities.list(), "vpn").map((entry) => vpnLink(entry)));

// Dials one tunnel, streaming progress. Every dial (first, boot restore, keepalive redial) also turns on TCP's MTU
// black-hole detection, since a tunnel's real packet ceiling is something no driver can read off the gateway. An
// unattended dial that stopped at a sign-in takes the tunnel's up marker with it: nothing can bring it back until a
// person signs it in, so the keepalive stops trying (vpn-keepalive.ts).
export async function* connectVpn(entry: VpnEntry, options: VpnDialOptions = {}): AsyncGenerator<IntenticLine> {
    const driver = vpnDrivers[entry.config.provider];
    try {
        yield* tunnelUp("vpn", await driver.missingTool(), () => driver.connect(entry.id, entry.config, options), {
            dir: vpnDir(),
            path: upMarkerPath(entry.id),
        });
    } catch (error) {
        if (error instanceof SignInNeeded) {
            await rm(upMarkerPath(entry.id), { force: true });
            intentMoved();
        }
        throw error;
    }
    intentMoved();
    const probing = await enableTcpMtuProbing();
    if (probing !== undefined) {
        yield {
            kind: "log",
            message: `Could not turn on TCP's MTU black-hole detection (${probing}). If small requests through ${entry.id} work but larger ones (a git push, an upload) hang, the tunnel carries smaller packets than this sandbox sends: set its MTU on the capability.`,
        };
    }
}

// Drops one tunnel; an already-down tunnel counts as success, since the goal state is just "not up".
export const disconnectVpn = async (entry: VpnEntry): Promise<void> => {
    await vpnDrivers[entry.config.provider].disconnect(entry.id, entry.config);
    await rm(upMarkerPath(entry.id), { force: true });
    intentMoved();
};

// Boot restore of every auto-connect VPN; a dead gateway logs a warning rather than failing boot.
export const reconnectVpns = (
    capabilities: CapabilitiesStore,
    logger: { info: (message: string) => void; warn: (message: string) => void },
): Promise<void> =>
    restoreTunnels(capabilities, logger, "vpn", {
        automatic: (config) => config.autoConnect === "on",
        isUp: async (entry) => {
            const { state } = await vpnDrivers[entry.config.provider].probe(entry.id, entry.config);
            return state === "connected" || state === "connecting";
        },
        up: (entry) => connectVpn(entry, { unattended: true }),
        words: { done: "reconnected", failed: "could not reconnect" },
    });
