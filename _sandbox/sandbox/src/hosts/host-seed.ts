import { join } from "node:path";
import { collidesWithReservedServer } from "@intentic/sandbox-contract/policy/reserved-servers";
import type { DeviceConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { z } from "zod";
import { capabilityCtx } from "../capabilities/capability.js";
import { deviceHandler } from "../capabilities/handlers/device.handler.js";
import type { Services } from "../composition.js";
import { defineDocument } from "../store/evolution/documents.js";
import { jsonFile } from "../store/json-file.js";

// Setup auto-connects the machine that ran the installer, granted only `sandboxes` (no shell, files or screen):
// consenting to run a sandbox is not consenting to a shell on your own laptop. The card is created once ever; the
// pairing re-arms every boot while that card stands, since only redemption burns it. Already-seeded ids are remembered
// on /history so a deleted card is never re-offered, and its pairing is never armed again either: redeemed, it would
// enroll a machine no card grants, which the hosts door refuses forever, after the machine agent already traded its
// working link for it (one link per sandbox). That is how a recreate cut a WSL distro off its own card (2026-10-08).

// What a setup-connected device may do; spelled out in full as this feature's whole security posture.
export const SETUP_HOST_SCOPES = {
    shell: "off",
    write: "off",
    screen: "off",
    control: "off",
    sandboxes: "on",
    destructive: "off",
    programs: "off",
    hearOutput: "off",
    hearMic: "off",
    seeCamera: "off",
    remoteView: "off",
    remoteControl: "off",
    remoteTerminal: "off",
    admin: "off",
    runUnasked: "off",
} as const;

// The machine's name in the UI, from the reported hostname; normalized as a person would write it, and never empty
// since an unnamed card is one nobody can find again. The id is also the device's MCP server name, so a hostname the
// daemon's own servers already answer to (`web`, `code`) is set apart, or the machine's tools would never mount.
export const hostIdFrom = (label: string): string => {
    const cleaned = label
        .trim()
        .toLowerCase()
        // The leading DNS label only: a machine calling itself `ada-laptop.lan` is `ada-laptop` here.
        .split(".")[0]
        ?.replaceAll(/[^a-z0-9-]+/g, "-")
        .replaceAll(/^-+|-+$/g, "");
    if (cleaned === undefined || cleaned === "") {
        return "this-device";
    }
    return collidesWithReservedServer("device", cleaned) ? `${cleaned}-device` : cleaned;
};

// OS slugs the devices extension has cards for; other platforms connect no device instead of failing apply.
const KNOWN_PLATFORMS = new Set(["linux", "windows"]);

// The card setup made for the machine that ran the installer, named as `seedSetupHost` names it. Absent when setup
// connected no device. Read from the container's own env, which every recreate replays.
export const setupHostCard = (config: { readonly hostPairToken: string; readonly hostPlatform: string; readonly hostLabel: string }): string | undefined =>
    config.hostPairToken === "" || !KNOWN_PLATFORMS.has(config.hostPlatform) ? undefined : hostIdFrom(config.hostLabel);

const SeededSchema = z.object({ ids: z.array(z.string()) });

export const hostSetupSeededDocument = defineDocument({
    root: "history",
    path: "host-setup-seeded.json",
    // Which device cards were already offered; carry, not identity, since it holds ids, never a token.
    portability: "carry",
    schema: SeededSchema,
});

// Which setup cards this sandbox has already offered, not whether the machine is connected or the token spent
// (host-peer.ts); its own file since it outlives both of those.
const seededCards = (historyRoot: string) =>
    jsonFile<z.infer<typeof SeededSchema>>(join(historyRoot, hostSetupSeededDocument.path), {
        parse: (raw) => SeededSchema.safeParse(raw).data,
        fallback: () => ({ ids: [] }),
        mode: 0o600,
        document: hostSetupSeededDocument,
    });

// Arms the setup pairing, creating the card on first run. Returns whether a card was written, not whether the pairing
// is live; an existing card is left exactly as it is, never reset to these defaults.
export const seedSetupHost = async (
    services: Services,
    seed: { readonly token: string; readonly platform: string; readonly label: string },
): Promise<{ offered: boolean; id: string }> => {
    const id = hostIdFrom(seed.label);
    if (seed.token === "" || !KNOWN_PLATFORMS.has(seed.platform)) {
        return { offered: false, id };
    }
    const seeded = seededCards(services.config.historyRoot);
    const offeredBefore = (await seeded.read()).ids.includes(id);
    const existing = (await services.capabilities.list()).find((capability) => capability.id === id && capability.kind === "device");
    // Offered once and since removed (or renamed): the owner's answer, and no pairing for a card that is gone.
    if (offeredBefore && existing === undefined) {
        return { offered: false, id };
    }
    // Armed before the card is written: the burn check is what makes this a no-op once the machine has enrolled.
    if (!(await services.hosts.seedPairing(id, seed.token)) || offeredBefore) {
        return { offered: false, id };
    }
    if (existing === undefined) {
        const config: DeviceConfig = { platform: seed.platform, ...SETUP_HOST_SCOPES };
        // Drains the handler's progress frames; nothing reads them at boot, though it still writes the pack and grant.
        for await (const frame of deviceHandler.apply(capabilityCtx(services), id, config)) {
            void frame;
        }
        await services.capabilities.upsert({ id, kind: "device", config });
    }
    // Also records a pre-existing card, so a sandbox older than this file gets fixed on its first boot here.
    await seeded.update((stored) => (stored.ids.includes(id) ? stored : { ids: [...stored.ids, id] }));
    return { offered: existing === undefined, id };
};
