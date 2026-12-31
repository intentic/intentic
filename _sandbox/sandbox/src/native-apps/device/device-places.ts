import { DEVICE_INSTALLER_FILES } from "@intentic/sandbox-contract/schemas/device-apps";
import { DEVICE_FEATURE_APP_FILES, DEVICE_FEATURE_APPS, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import { type AppOs, type AppPlaceBlock, type AppPlaceInfo, devicePlace } from "@intentic/sandbox-contract/schemas/native-apps";
import type { Services } from "../../composition.js";

/* THE OWNER'S COMPUTERS AS PLACES FOR APPS (2026-12-21): every device card, connected or not, with why it cannot take a
   press now, worded and ordered as the Run view's lanes are (_editor/web features/run/runLanes.ts): asleep or offline,
   an agent too old for apps, or "Run programs this sandbox sends" off. Read from the cards and the hub on every call,
   so a computer that connects, updates its agent or has its switch turned shows it on the next read. */

export type DevicePlacesServices = Pick<Services, "capabilities" | "hostHub">;

export interface DeviceSeen {
    readonly id: string;
    readonly os: AppOs;
    readonly online: boolean;
    readonly block: AppPlaceBlock | undefined;
    // Its agent answers installed_apps: connected, new enough, and either "Run programs" or "Run commands" on, which is
    // what the agent itself asks of a reading.
    readonly readable: boolean;
    // Its agent runs an installer sent to it.
    readonly takesFiles: boolean;
}

/** The kinds of installer a computer runs from a file; none where its agent takes none. */
export const fileTypesOf = ({ os, takesFiles }: Pick<DeviceSeen, "os" | "takesFiles">): readonly string[] => (takesFiles ? DEVICE_INSTALLER_FILES[os] : []);

// A card's platform as the Apps view names it; a computer whose card says nothing it knows is taken as Linux.
const osOfPlatform = (platform: string): AppOs => {
    const named = platform.toLowerCase();
    if (named.startsWith("win")) {
        return "windows";
    }
    return named === "macos" || named === "darwin" || named === "mac" ? "macos" : "linux";
};

// The Run view's order of the same blocks: asleep first, then too old, then the switch.
const blockOf = (seen: { readonly online: boolean; readonly apps: boolean; readonly programs: boolean }): AppPlaceBlock | undefined => {
    if (!seen.online) {
        return "offline";
    }
    if (!seen.apps) {
        return "agentTooOld";
    }
    return seen.programs ? undefined : "switchOff";
};

// The Run view's lane order: those that take a press, then those refusing until something is done there, then those
// asleep; by name within each.
const READINESS = { ready: 0, agentTooOld: 1, switchOff: 1, offline: 2 } as const satisfies Record<AppPlaceBlock | "ready", number>;

export const devicesSeen = async (services: DevicePlacesServices): Promise<DeviceSeen[]> => {
    const cards = await services.capabilities.list();
    return cards
        .flatMap((card): DeviceSeen[] => {
            if (card.kind !== "device") {
                return [];
            }
            const state = services.hostHub.state(card.id);
            const apps = state.online && deviceSupports(state.facts, DEVICE_FEATURE_APPS);
            const programs = card.config.programs === "on";
            return [
                {
                    id: card.id,
                    os: osOfPlatform(card.config.platform),
                    online: state.online,
                    block: blockOf({ online: state.online, apps, programs }),
                    readable: apps && (programs || card.config.shell === "on"),
                    takesFiles: apps && deviceSupports(state.facts, DEVICE_FEATURE_APP_FILES),
                },
            ];
        })
        .toSorted((one, other) => READINESS[one.block ?? "ready"] - READINESS[other.block ?? "ready"] || one.id.localeCompare(other.id));
};

export const placeOf = (seen: DeviceSeen): AppPlaceInfo => {
    const info: AppPlaceInfo = { place: devicePlace(seen.id), label: seen.id, os: seen.os, online: seen.online };
    if (seen.block !== undefined) {
        info.block = seen.block;
    }
    const files = fileTypesOf(seen);
    if (files.length > 0) {
        info.files = [...files];
    }
    return info;
};

// Why a press on this computer is refused, in the words its lane uses, with what would lift it.
export const blockWords = (seen: DeviceSeen, offline: string): string => {
    switch (seen.block) {
        case "offline":
            return offline;
        case "agentTooOld":
            return `The agent on "${seen.id}" is too old to list, open or install apps: update it there (\`intentic-machine upgrade\`, or Update on its Devices card), then try again.`;
        case "switchOff":
            return `"Run programs this sandbox sends" is off for "${seen.id}": turn it on in its Devices card to open, install or remove apps there.`;
        default:
            return `"${seen.id}" can take this now.`;
    }
};
