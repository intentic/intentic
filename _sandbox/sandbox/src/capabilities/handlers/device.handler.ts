import type { DeviceConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { DEVICE_AWAY_DETAIL, HOST_NATIVE_ENVIRONMENT, parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import type { CapabilityCtx } from "../capability.js";
import { HOST_TOOLS_NOTE, hostToolsNote } from "./host-skills.js";
import { peerHandler, type PeerHandlerSpec, refreshPeerSkill } from "./peer.handler.js";

/* A device of the user's OWN, one capability per machine, the id being its name: the peer handler (peers/) over the host door. */
const DEVICE: PeerHandlerSpec<DeviceConfig> = {
    kind: "device",
    noun: "device",
    where: "on that device",
    note: HOST_TOOLS_NOTE,
    // What the machine's native side said of itself at its last connect: on Intentic OS the skill says so too.
    noteFor: (ctx, id) => hostToolsNote(ctx.hostHub.state(id).facts),
    pairHint: "click Connect and run the one-liner on that device",
    // The editor reads this one as offline rather than as a setup to finish, so it is the contract's word.
    awayHint: DEVICE_AWAY_DETAIL,
    removal: "that machine's key is revoked, its link to this sandbox cut and what this sandbox kept of its use deleted; nothing on the machine itself is deleted",
    added: (id) => `Added "${id}". Run the one-time command its entry is offering on that device, the agent can work on it from the next turn.`,
    // Its standing key goes first: left behind by a failure, a key would connect a computer to a card made later under
    // this name. What was kept of its use goes with the card as well, whether or not it is connected.
    store: ({ hosts, osUsage, standingKeys }) => ({
        enrolled: hosts.enrolled,
        relabelCard: async (from, to) => {
            await standingKeys.relabel(from, to);
            await osUsage.rekey(from, to);
            return await hosts.relabelCard(from, to);
        },
        revokeCard: async (card) => {
            await standingKeys.drop(card);
            await osUsage.forget(card);
            return await hosts.revokeCard(card);
        },
    }),
    hub: (ctx) => ctx.hostHub,
    // One card holds every OS install on the machine; the enrollment store knows which (each record names its card),
    // so removing or renaming the card takes all of them in one write, the key each syncs this sandbox's files with too.
    echo: (host) => ({
        platform: host.platform,
        shell: host.shell,
        write: host.write,
        screen: host.screen,
        control: host.control,
        sandboxes: host.sandboxes,
        destructive: host.destructive,
        programs: host.programs,
        hearOutput: host.hearOutput,
        hearMic: host.hearMic,
        seeCamera: host.seeCamera,
        remoteView: host.remoteView,
        remoteControl: host.remoteControl,
        remoteTerminal: host.remoteTerminal,
        admin: host.admin,
        ...(host.roots !== undefined ? { roots: host.roots } : {}),
    }),
};
export const deviceHandler = peerHandler<DeviceConfig>(DEVICE);

/**
 * Brings a device's skill up to date with what its machine said as it connected (`connection` is the connection key):
 * the skill is written when the card is applied, usually before the machine has ever connected, so this is where an
 * Intentic OS box's section arrives. Only the native side speaks for the card; a card never applied is left alone.
 */
export const refreshDeviceSkill = async (ctx: CapabilityCtx, connection: string): Promise<boolean> => {
    const { card, environment } = parseHostConnection(connection);
    if (environment !== HOST_NATIVE_ENVIRONMENT) {
        return false;
    }
    const capability = (await ctx.capabilities.list()).find((entry) => entry.kind === "device" && entry.id === card);
    if (capability?.kind !== "device") {
        return false;
    }
    // (2026-12-25) A Windows PC installed anew as an Intentic OS box is still the owner's same card, with the switches they
    // set: only what system it is follows the machine.
    const onIntenticOs = ctx.hostHub.state(card).facts?.intenticOs !== undefined;
    const config: DeviceConfig = onIntenticOs ? { ...capability.config, platform: "linux" } : capability.config;
    if (config.platform !== capability.config.platform) {
        await ctx.capabilities.upsert({ ...capability, config });
    }
    return await refreshPeerSkill(DEVICE, ctx, card, config);
};
