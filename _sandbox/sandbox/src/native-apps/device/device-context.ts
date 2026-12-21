import type { AppListing } from "@intentic/sandbox-contract/schemas/native-apps";
import type { Services } from "../../composition.js";
import type { RelayServices } from "../../hosts/devices/device-tool-relay.js";
import { AppRefusal } from "../source.js";
import type { DeviceMachine } from "./device-machine.js";
import { blockWords, type DevicePlacesServices, type DeviceSeen, devicesSeen } from "./device-places.js";
import type { Readings } from "./device-readings.js";

/* WHAT THE DEVICE SOURCE HOLDS BETWEEN CALLS (2026-12-21), handed to its state read (device-state.ts) and its presses
   (device-presses.ts): the computers' agents, what was last heard from each (device-readings.ts), the apps whose last
   open failed, and the catalog as the last merge described it. */

export type DeviceSourceServices = DevicePlacesServices & RelayServices & Pick<Services, "turns">;

export interface DeviceAppsContext {
    readonly services: DeviceSourceServices;
    readonly machine: DeviceMachine;
    readonly readings: Readings;
    // An app's last open that failed, by its key, until it opens.
    readonly problems: Map<string, string>;
    // How long a state read waits for a computer's reading before answering with the one before it.
    readonly readWaitMs: number;
    // The catalog as the last merge described it, for a press that names a listing and for an app's listing and mark.
    listings: readonly AppListing[];
}

export const seenOf = async (context: DeviceAppsContext, device: string): Promise<DeviceSeen> => {
    const found = (await devicesSeen(context.services)).find((seen) => seen.id === device);
    if (found === undefined) {
        throw new AppRefusal("unknown", `No computer called "${device}" is connected to this sandbox.`);
    }
    return found;
};

// A computer that can take a press now, or the refusal naming what stands in the way.
export const pressable = async (context: DeviceAppsContext, device: string): Promise<DeviceSeen> => {
    const seen = await seenOf(context, device);
    if (seen.block !== undefined) {
        throw new AppRefusal("refused", blockWords(seen, context.services.hostHub.offline(device)));
    }
    return seen;
};
