import { coreFields } from "@intentic/capability-catalog";
import type { AudioSource } from "@intentic/sandbox-contract/schemas/audio";
import { DEVICE_AUDIO_SWITCH, type DeviceAudioSource, type DeviceAudioSourceKind } from "@intentic/sandbox-contract/schemas/device-audio";
import { opt } from "../../opt.js";
import type { CardHears } from "../remote/remote-access.js";

/* WHAT THE BROKER LISTS (schemas/audio.ts AudioSource). Every device, its sources granted or not, so an agent can tell
   the owner which switch to turn on rather than guess: remoted's own listing where its uplink is up (each output and
   microphone, the default among them marked, and the programs playing sound), else the card's two switches and what the
   hub holds of the device, without waking it. A source that cannot be opened says why in one sentence, naming its card
   switch by the label the card shows. */

export type HearSwitch = "hearOutput" | "hearMic";

// The card's own words, if the catalog lost them.
const FALLBACK_LABELS = { hearOutput: "Hear what this computer plays", hearMic: "Hear its microphone" } as const satisfies Record<HearSwitch, string>;

let switchLabels: Readonly<Record<HearSwitch, string>> | undefined;

/** A hearing switch's label on the device card. */
const switchLabel = (key: HearSwitch): string => {
    if (switchLabels === undefined) {
        const fields = coreFields("device");
        switchLabels = {
            hearOutput: fields.find((field) => field.key === "hearOutput")?.label ?? FALLBACK_LABELS.hearOutput,
            hearMic: fields.find((field) => field.key === "hearMic")?.label ?? FALLBACK_LABELS.hearMic,
        };
    }
    return switchLabels[key];
};

/** The sentence a source whose switch is off says. */
export const switchOffWords = (device: string, key: HearSwitch): string => `Turn on "${switchLabel(key)}" on ${device}'s card to let this sandbox hear it.`;

/** The words for a stream remoted refused: the switch it names, else remoted's own. */
export const refusedWords = (device: string, refusal: { readonly error: string; readonly switch?: HearSwitch }): string =>
    refusal.switch === undefined ? `"${device}" refused: ${refusal.error}` : switchOffWords(device, refusal.switch);

/** The PulseAudio source a ref is offered as: `rog:output` → `rog.output`, `rog:mic:usb-microphone-3f2a1c` →
 * `rog.mic.usb-microphone-3f2a1c`, `rog:app:4120` → `rog.app-4120`. Pure. */
export const pulseSourceName = (ref: string): string => {
    const at = ref.indexOf(":");
    const source = ref.slice(at + 1);
    return `${ref.slice(0, at)}.${source.startsWith("app:") ? source.replace(":", "-") : source.replace(":", ".")}`;
};

export interface DeviceFactsForListing {
    readonly device: string;
    // Offline, or an agent too old to be heard; undefined when it can be.
    readonly refusal: string | undefined;
    readonly hears: CardHears;
    // remoted's listing where its uplink is up and it answered.
    readonly listed: readonly DeviceAudioSource[] | undefined;
}

export interface ListingLive {
    // A device stream of the ref is open now, and its readers.
    readonly live: (ref: string) => { readonly live: boolean; readonly readers: number };
    // The Pulse source a granted ref is offered as, while the sandbox's audio server runs.
    readonly pulseSource: (ref: string) => string | undefined;
}

const CARD_KINDS: readonly DeviceAudioSourceKind[] = ["output", "mic"];

/** What a source the card names is called before the computer says: `What rog plays`, `rog's microphone`. Pure. */
export const cardLabel = (device: string, kind: DeviceAudioSourceKind): string => (kind === "mic" ? `${device}'s microphone` : `What ${device} plays`);

const entry = (device: string, source: Omit<DeviceAudioSource, "listeners">, live: ListingLive): AudioSource => {
    const ref = `${device}:${source.id}`;
    const now = live.live(ref);
    return {
        ref,
        device,
        source: source.id,
        kind: source.kind,
        label: source.label,
        ...opt("endpoint", source.endpoint),
        ...opt("isDefault", source.isDefault),
        ...opt("pid", source.pid),
        ...opt("process", source.process),
        available: source.available,
        granted: source.granted,
        ...opt("reason", source.reason),
        live: now.live,
        readers: now.readers,
        ...opt("pulseSource", source.granted ? live.pulseSource(ref) : undefined),
    };
};

// A device's sources from what is held of it, remoted not asked: its output and microphone, as its card allows.
const fromCard = (facts: DeviceFactsForListing, live: ListingLive): AudioSource[] =>
    CARD_KINDS.map((kind) => {
        const key = DEVICE_AUDIO_SWITCH[kind];
        const granted = facts.refusal === undefined && facts.hears[key];
        const reason = facts.refusal ?? (granted ? undefined : switchOffWords(facts.device, key));
        // Available on the grant alone: opening it is what wakes the computer, which then says if it has no such device.
        return entry(facts.device, { id: kind, kind, label: cardLabel(facts.device, kind), available: granted, granted, ...opt("reason", reason) }, live);
    });

// remoted's own listing: a source it says is not granted names the switch, one it cannot open says remoted's reason.
const fromRemoted = (device: string, listed: readonly DeviceAudioSource[], live: ListingLive): AudioSource[] =>
    listed.map((source) => {
        const reason = !source.granted ? switchOffWords(device, DEVICE_AUDIO_SWITCH[source.kind]) : source.available ? undefined : (source.reason ?? "it cannot be opened on the computer right now");
        const { reason: _said, ...rest } = source;
        return entry(device, { ...rest, ...opt("reason", reason) }, live);
    });

/** One device's sources as the broker lists them. Pure. */
export const deviceListing = (facts: DeviceFactsForListing, live: ListingLive): AudioSource[] =>
    facts.refusal === undefined && facts.listed !== undefined ? fromRemoted(facts.device, facts.listed, live) : fromCard(facts, live);
