import type { DeviceScopes } from "./capabilities.js";
import type { DeviceFeature } from "./hosts.js";
import { z } from "zod";

/* NATIVE CAPABILITIES A HOST LENDS A SANDBOX (2026-12-02). A sandbox is isolated from the computers around it: its own
   container, its own filesystem, nothing of the owner's machines unless asked. Where one of those computers has
   something native that the sandbox's work is better for (a GPU to render or train on, the sound it plays and hears,
   its cameras, its screen) it may LEND it, and every such capability is lent the same way, under the same rules:

   1. Consent lives where the capability does. What the sandbox's own container is given (a GPU) is the sandbox's
      setting; what is captured on one of the owner's computers (its sound, its cameras, its screen) is that computer's
      card switch, enforced by that computer's own agent, never by the sandbox, so a sandbox that is not trusted cannot
      widen it. Every switch is off until the owner turns it on.
   2. One of two transports, chosen by where the capability can live, never by convenience:
      - `container`: passed into the container when it starts (a device node and its driver libraries, as `--gpus` or
        /dev/dxg). Native speed, no network; changing it recreates the sandbox. Only for what has no privacy content and
        lives on the very machine the sandbox runs on.
      - `device-link`: opened on the computer by its agent and carried over the link it already holds to the sandbox
        (intentic-remoted's uplink). Works for any connected computer, the sandbox's own host included, switches on and
        off while the sandbox runs, and is the only transport for a sensor: on a Windows PC its sound and cameras live
        on the metal, out of the distro's reach, and a sensor's consent, indicator and audit belong on that computer.
   3. Used only while something reads it: a sensor opens on the computer when the first reader in a sandbox starts and
      closes when the last stops, never kept warm.
   4. Shown at the computer for as long as it is in use ("rog-sandbox is listening to Speakers", "… is watching ASUS FHD
      webcam"), every start and stop in that computer's audit log, its content never logged.
   5. Revocable live: turning a switch off ends what it covered within a second, the reader told `revoked`.
   6. Told to agents only where lent: a turn hears of a capability only where some computer it may reach lends it, and
      `host-capabilities` lists them all with the switch to ask for, so an agent asks the owner rather than routing
      around a refusal.

   A new capability (a USB or serial device, a phone's sensors) is an entry in HOST_CAPABILITIES, a switch or a setting
   for its consent, and a transport above; nothing about it is invented anew. */

export const HostCapabilityIdSchema = z.enum(["gpu", "screen", "sound-output", "microphone", "camera"]);
export type HostCapabilityId = z.infer<typeof HostCapabilityIdSchema>;

export const HostCapabilityTransportSchema = z.enum(["container", "device-link"]);
export type HostCapabilityTransport = z.infer<typeof HostCapabilityTransportSchema>;

// Where the owner's yes lives: a setting of this sandbox's (the GPU's `docker.gpu` capability), or a switch on a
// computer's card (schemas/capabilities.ts DeviceScopesSchema), by its key.
export type HostCapabilityConsent =
    | { readonly where: "sandbox"; readonly setting: string; readonly label: string }
    | { readonly where: "device"; readonly switch: keyof DeviceScopes; readonly label: string };

export interface HostCapability {
    readonly id: HostCapabilityId;
    readonly label: string;
    readonly transport: HostCapabilityTransport;
    readonly consent: HostCapabilityConsent;
    // The device feature a computer's agent advertises once it can lend it (schemas/hosts.ts); absent where every agent can.
    readonly feature?: DeviceFeature;
    // The broker's default endpoint on the native connection, where the capability has one.
    readonly endpoint?: "output" | "mic" | "default";
    // How an agent uses it, in one line.
    readonly use: string;
}

export const HOST_CAPABILITIES: readonly HostCapability[] = [
    {
        id: "gpu",
        label: "GPU",
        transport: "container",
        consent: { where: "sandbox", setting: "gpu", label: "GPU on the sandbox's Docker capability" },
        use: "`gpu-run <command>` gives one command the GPU; everything else stays on the CPU",
    },
    {
        id: "screen",
        label: "Screen",
        transport: "device-link",
        consent: { where: "device", switch: "screen", label: "See the screen" },
        use: "the `devices` server's `screenshot` tool",
    },
    {
        id: "sound-output",
        endpoint: "output",
        label: "What it plays",
        transport: "device-link",
        consent: { where: "device", switch: "hearOutput", label: "Hear what this computer plays" },
        feature: "audio",
        use: "`host-audio record <device>:output`, the PulseAudio source `<device>.output`, the `audio` tools",
    },
    {
        id: "microphone",
        endpoint: "mic",
        label: "Microphone",
        transport: "device-link",
        consent: { where: "device", switch: "hearMic", label: "Hear its microphone" },
        feature: "audio",
        use: "`host-audio record <device>:mic`, the PulseAudio source `<device>.mic`, the `audio` tools",
    },
    {
        id: "camera",
        endpoint: "default",
        label: "Cameras",
        transport: "device-link",
        consent: { where: "device", switch: "seeCamera", label: "See through its cameras" },
        feature: "camera",
        use: "`host-camera snap|stream|serve <device>:default`, the `camera` tools",
    },
];

/* WHAT IS LENT TO THIS SANDBOX NOW, one row per capability and computer (the GPU's on the computer the sandbox runs on):
   - `lent`: granted. Passive discovery leaves physical readiness unverified until inventory answers.
   - `unavailable`: a pause or missing device prevents use.
   - `not-granted`: the computer can lend it and its switch (or the sandbox's setting) is off; `ask` is the command
     that asks the owner for it on a card;
   - `unsupported`: the computer has no such thing, or its agent is too old to lend it (`reason` says which);
   - `offline`: the computer is not connected now. */
export const LentStateSchema = z.enum(["lent", "not-granted", "unsupported", "offline", "unavailable"]);
export type LentState = z.infer<typeof LentStateSchema>;

export const LentCapabilitySchema = z.object({
    capability: HostCapabilityIdSchema,
    label: z.string(),
    transport: HostCapabilityTransportSchema,
    // The computer lending it; for a `container` capability, the one this sandbox runs on when it is known.
    device: z.string().optional(),
    state: LentStateSchema,
    evidence: z.enum(["device-feature", "card", "device-node", "runtime"]).optional(),
    lastSeen: z.number().optional(),
    observedAt: z.number().optional(),
    machineId: z.string().optional(),
    ref: z.string().optional(),
    environments: z.array(z.string()).optional(),
    readiness: z.enum(["unverified", "detected", "paused", "missing"]).optional(),
    reason: z.string().optional(),
    use: z.string(),
    ask: z.string().optional(),
});
export type LentCapability = z.infer<typeof LentCapabilitySchema>;

export const HostCapabilitiesSchema = z.object({ capabilities: z.array(LentCapabilitySchema) });
export type HostCapabilities = z.infer<typeof HostCapabilitiesSchema>;
