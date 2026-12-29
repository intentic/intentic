import { type Capability, DeviceConfigSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { SETUP_HOST_SCOPES } from "../host-seed.js";
import { isFirstOf, meet } from "./first-meeting.js";

const FULL = { shell: "on", write: "on", screen: "on", control: "on", sandboxes: "on", destructive: "on", admin: "on", programs: "on" } as const;
const INTENTIC_OS: Pick<DeviceFacts, "intenticOs"> = {
    intenticOs: { name: "Intentic OS", edition: "desktop", version: "2026.12.29.0", channel: "stable" },
};

const world = (scopes: Partial<Record<keyof typeof FULL, "on" | "off">>) => {
    let card: Capability = { id: "box", kind: "device", config: DeviceConfigSchema.parse({ platform: "linux", ...scopes }) };
    const pushed: unknown[] = [];
    const services = unstubbed<Services>("services", {
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [card], upsert: async (next) => void (card = next) }),
        hostHub: unstubbed<Services["hostHub"]>("hostHub", { pushScopes: async (_id, next) => pushed.push(next) > 0 }),
    });
    return { services, pushed, config: () => card.config };
};

test("a card's first computer, if it runs Intentic OS, is only looked at until its owner says more", async () => {
    const { services, pushed, config } = world(FULL);
    isFirstOf("box");
    expect(await meet(services, "box", INTENTIC_OS)).toBe(true);
    const looks = { shell: "off", write: "off", screen: "on", control: "off", sandboxes: "off", destructive: "off", admin: "off", programs: "off" };
    expect(config()).toMatchObject(looks);
    expect(pushed).toEqual([config()]);
    // What the owner says after that stands, at every later connection.
    expect(await meet(services, "box", INTENTIC_OS)).toBe(false);
});

test("a card that had a computer before, one of another system, and the card setup made keep their switches", async () => {
    const met = world(FULL);
    expect(await meet(met.services, "box", INTENTIC_OS)).toBe(false);
    isFirstOf("box");
    expect(await meet(met.services, "box", {})).toBe(false);
    expect(met.config()).toMatchObject(FULL);

    const own = world(SETUP_HOST_SCOPES);
    isFirstOf("box");
    expect(await meet(own.services, "box", INTENTIC_OS)).toBe(false);
    expect(own.config()).toMatchObject({ sandboxes: "on", shell: "off", screen: "off" });
});
