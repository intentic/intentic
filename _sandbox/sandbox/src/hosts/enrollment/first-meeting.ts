import type { DeviceConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { type DeviceFacts, HOST_NATIVE_ENVIRONMENT, parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import type { Services } from "../../composition.js";

/* A PC WITH INTENTIC OS OPENS ITSELF TO NO AGENT (2026-12-29). A new computer's card is made with Full control under
   Comfort, before anybody can know what it runs. On Intentic OS agents work in sandboxes, and a command on the PC itself
   runs as the person: next to their files, and to the browser that holds their sign-ins. So the first computer a card
   meets, if it is one of those, sets that card to only looking, and the owner allows more on it (the dialog that added it
   asks, AddDeviceDialog.vue). A card that had a computer before keeps what its owner said, the same PC installed anew
   among them. */

/** What leaves an agent only looking, as the editor's Observe does (capabilities/model/previews.ts). */
const ONLY_LOOKS = {
    shell: "off",
    write: "off",
    control: "off",
    sandboxes: "off",
    destructive: "off",
    admin: "off",
    programs: "off",
} as const satisfies Partial<DeviceConfig>;

/** A card that lets agents do more there than look after its sandboxes, which is all that setup's own card allows. */
const isOpen = (config: DeviceConfig): boolean =>
    [config.shell, config.write, config.control, config.destructive, config.admin, config.programs].includes("on");

// The enrollments that are their card's first, from their redemption to their first connection, which follows at once. In
// memory: a restart between the two leaves the card as its dialog shows it.
const firsts = new Set<string>();

/** The cards that have a computer already, asked before a pairing is redeemed. */
export const cardsWithComputers = async ({ hosts }: Pick<Services, "hosts">): Promise<ReadonlySet<string>> =>
    new Set((await hosts.list()).map(({ card }) => card));

export const isFirstOf = (enrollment: string): void => void firsts.add(enrollment);

/** The connection `id` is up and said what it is. Answers whether its card was set to only looking. */
export const meet = async (
    services: Pick<Services, "capabilities" | "hostHub">,
    id: string,
    facts: Pick<DeviceFacts, "intenticOs">,
): Promise<boolean> => {
    const { card, environment } = parseHostConnection(id);
    if (!firsts.delete(id) || facts.intenticOs === undefined || environment !== HOST_NATIVE_ENVIRONMENT) {
        return false;
    }
    const capability = (await services.capabilities.list()).find((entry) => entry.kind === "device" && entry.id === card);
    if (capability?.kind !== "device" || !isOpen(capability.config)) {
        return false;
    }
    const config: DeviceConfig = { ...capability.config, ...ONLY_LOOKS };
    await services.capabilities.upsert({ ...capability, config });
    await services.hostHub.pushScopes(id, config);
    return true;
};
