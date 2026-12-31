import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import type { DeviceAppsContext, DeviceSourceServices } from "../device/device-context.js";
import { type DeviceMachine, deviceMachine } from "../device/device-machine.js";
import { devicesSeen, placeOf } from "../device/device-places.js";
import { cancelOn, fixOf, installFileOn, installOn, openOn, removeOn } from "../device/device-presses.js";
import { newReadings } from "../device/device-readings.js";
import { fitsFor, stateOf } from "../device/device-state.js";
import type { AppSource } from "../source.js";

/* THE OWNER'S COMPUTERS AS AN APP SOURCE (2026-12-21): each computer with a device card is a place; its machine agent
   (tools/native-apps/ in _devices/machine, the `apps` feature) lists what is installed there, opens an app on its own
   screen, and installs and removes with the computer's package manager (winget, Flatpak or apt, Homebrew). Any
   listing another source described gets a fit on every computer one of whose managers has a package id for it.

   The parts are in ../device/: which computers are places and why one cannot take a press (device-places.ts), what
   their agents say as the Apps view draws it (device-apps-mapping.ts), the readings and jobs last heard
   (device-readings.ts), the state read (device-state.ts) and the presses (device-presses.ts). */

export type { DeviceSourceServices } from "../device/device-context.js";

export interface DeviceSourceDeps {
    readonly machine?: DeviceMachine;
    readonly publish?: () => void;
    // How long a state read waits for a computer's reading before answering with the one before it.
    readonly readWaitMs?: number;
    // How often a computer with a job under way is asked how it moves.
    readonly followMs?: number;
}

const READ_WAIT_MS = 2_500;
const FOLLOW_MS = 1_500;

export const createDeviceSource = (services: DeviceSourceServices, deps: DeviceSourceDeps = {}): AppSource => {
    const machine = deps.machine ?? deviceMachine(services);
    const context: DeviceAppsContext = {
        services,
        machine,
        readings: newReadings(machine, deps.publish ?? (() => publishRuntimeChange("apps")), deps.followMs ?? FOLLOW_MS),
        problems: new Map(),
        readWaitMs: deps.readWaitMs ?? READ_WAIT_MS,
        listings: [],
    };
    return {
        id: "device",
        label: "Your computers",
        // Said by each computer for itself (`AppPlaceInfo.files`): what the view reads here is what installs in the sandbox.
        files: [],
        places: async () => (await devicesSeen(services)).map(placeOf),
        state: async (places) => await stateOf(context, places),
        fitsFor: async (listings, places) => fitsFor(context, listings, places),
        install: async (input) => await installOn(context, input),
        installFile: async (input, installing) => await installFileOn(context, input, installing),
        open: async ({ key }) => await openOn(context, key),
        remove: async ({ key }) => await removeOn(context, key),
        cancel: async ({ id }) => await cancelOn(context, id),
        fix: async (input, start) => await fixOf(context, input, start),
    };
};
