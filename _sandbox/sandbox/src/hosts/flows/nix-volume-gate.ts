import type { DeviceSandbox, DeviceSandboxFlow, DeviceSandboxOp } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { DEV_VERSION, isNewer } from "@intentic/sandbox-contract/state/versions";
import { sandboxSlugOf } from "@intentic/sandbox-run";
import type { Services } from "../../composition.js";
import { type NixStoreVolume, readNixStoreVolume } from "../../environment/nix/nix-store-volume.js";

/* NEVER HAND A RECREATE TO AN IC THAT DROPS THE NIX VOLUME (2026-12-09). The sandbox's Nix store lives on a volume of
   its own (intentic-nix-<slug>), which ic mounts at /nix on every container it makes, but only from the release after
   LAST_IC_WITHOUT_NIX_VOLUME (_hosts/ic nix_store.rs). On rog that day a sandbox built from main asked the device for a
   rebuild, the device ran its released ic 1.444.0, and the container came back without /nix: a 23 GB store sat intact
   but detached in its volume and every Nix tool was gone, with nothing said. So a relay that ends with the device's ic
   making THIS sandbox's container again is refused here, before anything reaches the machine, while the store lives on
   its volume (src/environment/nix/nix-store-volume.ts) and that ic is a release that would leave it behind. It is the
   one place every such relay passes (device-reports.ts manageDeviceSandbox): the Rebuild button and the wait for idle
   agents, Update and the update that waits for quiet, Roll back, a shape applied now, a start or restart applying a
   saved shape, a reconnect, and a move onto that computer. Another sandbox on the device is not this daemon's to judge:
   whether its store is on a volume is known only inside it. */

// The newest ic release that runs a sandbox without its Nix volume; bin/environment-nix-store.mjs says the same version
// to an agent that finds its store detached.
export const LAST_IC_WITHOUT_NIX_VOLUME = "1.444.0";

/** Whether an ic of `version` mounts the volume: a release after the last that did not, or a working-tree build. Pure. */
export const icMountsNixVolume = (version: string): boolean => version === DEV_VERSION || isNewer(version, LAST_IC_WITHOUT_NIX_VOLUME);

/**
 * Whether `flow` ends with the device's ic making the sandbox's container anew (_hosts/ic sandbox/recreate.rs and its
 * callers): an update, a rebuild and a rollback swap it; a shape applied now may (a swap- or cap-only change goes live,
 * anything else recreates), as does a start or restart while a shape is saved for it (power.rs), `savedForRestart` being
 * what the device last reported; a reconnect makes it again (connect.rs), and a move makes it on the computer it goes
 * to. A live apply, a stop, a prepare and a shape saved for later recreate nothing. Pure.
 */
export const recreatesContainer = (flow: DeviceSandboxFlow, savedForRestart: boolean | undefined): boolean => {
    switch (flow.op) {
        case "update":
        case "rebuild":
        case "rollback":
        case "reconnect":
        case "move-prepare":
        case "move-in":
            return true;
        case "reshape":
            return flow.later !== true;
        case "set-shape":
            return flow.when === "now";
        case "start":
        case "restart":
            return savedForRestart === true;
        default:
            return false;
    }
};

// What the owner does again once the device can, by the op that was refused.
const AGAIN = new Map<DeviceSandboxOp, string>([
    ["update", "update"],
    ["rebuild", "rebuild"],
    ["rollback", "roll back"],
    ["reshape", "apply the change"],
    ["set-shape", "apply the change"],
    ["start", "start it"],
    ["restart", "restart it"],
    ["reconnect", "reconnect"],
    ["move-prepare", "move it"],
    ["move-in", "move it"],
]);

export interface NixVolumeCase {
    // The device the relay goes to, by the id its card names it.
    readonly id: string;
    readonly flow: DeviceSandboxFlow;
    // This sandbox's slug on its device; undefined for one no device runs by name.
    readonly ownSlug: string | undefined;
    // The device's ic as its agent described it; undefined when it did not (no description, or an agent older than it).
    readonly ic: DeviceFacts["ic"];
    // Whether the device last reported a shape saved for this sandbox's next restart; undefined when it was not read.
    readonly savedForRestart: boolean | undefined;
}

/**
 * The refusal for `flow`, given where this sandbox's store is (`store`, read only when the rest asks for it); undefined
 * when it may go. `unknownIc` is said to the caller to log: a relay to a device whose ic is unknown goes ahead.
 */
export const nixVolumeRefusalOf = async (
    { id, flow, ownSlug, ic, savedForRestart }: NixVolumeCase,
    store: () => Promise<NixStoreVolume | undefined>,
): Promise<{ readonly refusal: string } | { readonly unknownIc: true } | undefined> => {
    if (ownSlug === undefined || flow.slug !== ownSlug || !recreatesContainer(flow, savedForRestart)) {
        return undefined;
    }
    if (ic !== undefined && icMountsNixVolume(ic.version)) {
        return undefined;
    }
    const where = await store();
    if (where === undefined) {
        return undefined;
    }
    if (ic === undefined) {
        return { unknownIc: true };
    }
    const volume = `intentic-nix-${ownSlug}`;
    const again = AGAIN.get(flow.op) ?? "try again";
    const fix = `Update the Intentic agent on "${id}" to a release newer than ${LAST_IC_WITHOUT_NIX_VOLUME} (it brings its own ic), then ${again}`;
    return {
        refusal:
            where === "mounted"
                ? `This sandbox's Nix store is on its own volume (${volume}), and the ic on "${id}" (${ic.version}) starts a sandbox without that volume: through it, this sandbox would come back with every Nix package gone, the store left behind in the volume. Nothing was changed. ${fix}.`
                : `This sandbox's Nix store is on its own volume (${volume}), which this container was already started without, and the ic on "${id}" (${ic.version}) would leave it out again. Nothing was changed. ${fix}: that brings the store back, packages and all.`,
    };
};

/**
 * Why `flow` must not reach device `id`, undefined when it may go: the case read off this daemon (its slug, the device's
 * described ic, what the device last listed for the sandbox, `listed`), the store off this container's /nix and history
 * volume. A device whose ic is unknown is logged and let through.
 */
export const nixVolumeRefusalFor = async (
    services: Pick<Services, "config" | "hostHub" | "logger">,
    id: string,
    flow: DeviceSandboxFlow,
    listed: readonly DeviceSandbox[] | undefined,
): Promise<string | undefined> => {
    const sandbox = listed?.find((each) => each.slug === flow.slug);
    const nixCase: NixVolumeCase = {
        id,
        flow,
        ownSlug: sandboxSlugOf(services.config.sandbox.name),
        ic: services.hostHub.state(id).facts?.ic,
        savedForRestart: sandbox === undefined ? undefined : sandbox.resources?.desired !== undefined,
    };
    const verdict = await nixVolumeRefusalOf(nixCase, async () => await readNixStoreVolume({ historyRoot: services.config.historyRoot }));
    if (verdict !== undefined && "unknownIc" in verdict) {
        services.logger.warn(
            { host: id, op: flow.op },
            "this sandbox's Nix store is on its own volume and the device did not say which ic it runs: relayed anyway, though an ic older than the volume would start the sandbox without it",
        );
        return undefined;
    }
    return verdict?.refusal;
};
