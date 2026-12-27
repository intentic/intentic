import { type Device, machinesOf } from "@intentic/sandbox-contract/schemas/devices";
import { hostEntry } from "../../../models/sandbox/devices/deviceFacts";
import { deviceNotListing, deviceSyncingSandbox } from "../../../models/sandbox/devices/deviceRows";

// HOW FAR THIS PAGE GETS ON THE WAY TO A SANDBOX, for a fix that runs on the computer holding it: page, computer, its
// sandboxes. What HostDoor.vue draws beside the fix, or in place of its button. Pure, so each case is checked without
// mounting anything (doorStanding.test.ts).

export type DoorStanding =
    // The button works; the computer cannot list its sandboxes meanwhile, so the fix may be slow there too.
    | { readonly kind: `strained`; readonly name: string; readonly said: string }
    // Connected, and could not list: the sandbox may well be there, and nothing says so.
    | { readonly kind: `unlisted`; readonly name: string; readonly said: string }
    // The one computer that is away, which every other one's list leaves as the place.
    | { readonly kind: `offline`; readonly name: string }
    // Copies this sandbox's files and is not connected as a computer; `card` is what connects it.
    | { readonly kind: `unconnected`; readonly name: string; readonly card: string }
    // No computer to name.
    | { readonly kind: `nobody` };

const strained = (devices: readonly Device[], hostId: string): DoorStanding | undefined => {
    const door = devices.find((device) => device.hostId === hostId);
    return door?.sandboxes === undefined && door?.sandboxesUnread !== undefined
        ? { kind: `strained`, name: machineName(devices, door), said: door.sandboxesUnread }
        : undefined;
};

// The computer's name, not its door's: a distro's own is "Arch Linux".
const machineName = (devices: readonly Device[], door: Device): string =>
    machinesOf(devices).find((machine) => machine.environments.includes(door))?.label ?? door.label;

/** Undefined where there is nothing to say: `hostId` is a door in good order. */
export const doorStanding = (devices: readonly Device[], slug: string | undefined, hostId: string | undefined): DoorStanding | undefined => {
    if (hostId !== undefined) {
        return strained(devices, hostId);
    }
    const syncing = deviceSyncingSandbox(devices, slug);
    const card = hostEntry(syncing?.platform);
    if (syncing !== undefined && card !== undefined) {
        return { kind: `unconnected`, name: syncing.label, card };
    }
    const unlisted = deviceNotListing(devices);
    if (unlisted?.sandboxesUnread !== undefined) {
        return { kind: `unlisted`, name: machineName(devices, unlisted), said: unlisted.sandboxesUnread };
    }
    const away = machinesOf(devices.filter((device) => device.hostId !== undefined)).filter((machine) =>
        machine.environments.every((device) => device.online !== true),
    );
    const [only] = away;
    return only !== undefined && away.length === 1 ? { kind: `offline`, name: only.label } : { kind: `nobody` };
};
