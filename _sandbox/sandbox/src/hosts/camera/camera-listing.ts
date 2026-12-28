import { coreFields } from "@intentic/capability-catalog";
import type { Camera } from "@intentic/sandbox-contract/schemas/camera";
import { DEVICE_CAMERA_SWITCH, type DeviceCamera } from "@intentic/sandbox-contract/schemas/device-camera";
import { opt } from "../../opt.js";

/* WHAT THE CAMERA BROKER LISTS (schemas/camera.ts Camera). Every computer whose agent can lend its cameras, each camera
   granted or not, so an agent can tell the owner which switch to turn on rather than guess: remoted's own listing where
   its uplink is up (formats and controls with it while granted), else one `<device>:default` from the card's switch and
   what the hub holds of the device, without waking it. A camera that cannot be opened says why in one sentence, naming
   the card switch by the label the card shows. */

// The card's own words, if the catalog lost them (or has not been given them yet).
const FALLBACK_LABEL = "See through its cameras";

/** The camera switch's label on the device card. */
const seeCameraLabel = (): string => coreFields("device").find((field) => field.key === DEVICE_CAMERA_SWITCH)?.label ?? FALLBACK_LABEL;

/** The sentence a camera whose switch is off says. */
export const switchOffWords = (device: string): string => `Turn on "${seeCameraLabel()}" on ${device}'s card to let this sandbox see through its cameras.`;

/** The words for a call remoted refused: the switch it names, else remoted's own. */
export const refusedWords = (device: string, refusal: { readonly error: string; readonly switch?: "seeCamera" }): string =>
    refusal.switch === undefined ? `"${device}" refused: ${refusal.error}` : switchOffWords(device);

/** What a camera is called before its computer says: `rog's camera`. Pure. */
export const cardLabel = (device: string): string => `${device}'s camera`;

export interface DeviceFactsForListing {
    readonly device: string;
    // Offline, or an agent too old to lend its cameras; undefined when it can.
    readonly refusal: string | undefined;
    // The card's `seeCamera`.
    readonly sees: boolean;
    // remoted's listing where its uplink is up and it answered.
    readonly listed: readonly DeviceCamera[] | undefined;
}

// A device stream of the ref is open now, and how many readers here share it.
export type ListingLive = (ref: string) => { readonly live: boolean; readonly readers: number };

const entry = (device: string, camera: Omit<DeviceCamera, "watchers">, live: ListingLive): Camera => {
    const ref = `${device}:${camera.id}`;
    const now = live(ref);
    return {
        ref,
        device,
        camera: camera.id,
        label: camera.label,
        kind: camera.kind,
        facing: camera.facing,
        available: camera.available,
        granted: camera.granted,
        ...opt("reason", camera.reason),
        live: now.live,
        readers: now.readers,
        ...opt("formats", camera.granted ? camera.formats : undefined),
        ...opt("controls", camera.granted ? camera.controls : undefined),
    };
};

// A device's camera from what is held of it, remoted not asked: its default one, as its card allows.
const fromCard = (facts: DeviceFactsForListing, live: ListingLive): Camera[] => {
    const granted = facts.refusal === undefined && facts.sees;
    const reason = facts.refusal ?? (granted ? undefined : switchOffWords(facts.device));
    return [
        entry(
            facts.device,
            {
                id: "default",
                label: cardLabel(facts.device),
                kind: "color",
                facing: "unknown",
                available: false,
                granted,
                reason: reason ?? "Access is granted. The computer has not reported its devices yet.",
            },
            live,
        ),
    ];
};

// remoted's own listing: a camera it says is not granted names the switch, one it cannot open says remoted's reason.
const fromRemoted = (device: string, listed: readonly DeviceCamera[], live: ListingLive): Camera[] =>
    listed.map((camera) => {
        const reason = !camera.granted ? switchOffWords(device) : camera.available ? undefined : (camera.reason ?? "it cannot be opened on the computer right now");
        const { reason: _said, watchers: _all, ...rest } = camera;
        return entry(device, { ...rest, ...opt("reason", reason) }, live);
    });

/** One device's cameras as the broker lists them. Pure. */
export const deviceListing = (facts: DeviceFactsForListing, live: ListingLive): Camera[] =>
    facts.refusal === undefined && facts.listed !== undefined ? fromRemoted(facts.device, facts.listed, live) : fromCard(facts, live);
