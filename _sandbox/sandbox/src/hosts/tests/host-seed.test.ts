import { DeviceConfigSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { hostIdFrom, SETUP_HOST_SCOPES } from "../host-seed.js";

// Setup auto-connects the installer's machine with no explicit consent step, so what it grants is held here: a switch
// added to the card later fails this until someone decides whether an auto-connection gets it.
test("a device connected by setup may manage sandboxes and do nothing else", () => {
    // `platform` names the card; `roots` is a path list, meaningless with no file access granted.
    const { platform: _platform, roots: _roots, ...switches } = DeviceConfigSchema.parse({ platform: "linux", ...SETUP_HOST_SCOPES });
    const { sandboxes, ...rest } = switches;
    expect(sandboxes).toBe("on");
    expect(new Set(Object.values(rest))).toEqual(new Set(["off"]));
    expect(Object.keys(SETUP_HOST_SCOPES).toSorted()).toEqual(Object.keys(switches).toSorted());
});

test("the machine's name becomes an id the agent can address it by", () => {
    expect(hostIdFrom("Ada-Laptop")).toBe("ada-laptop");
    expect(hostIdFrom("ada-laptop.lan")).toBe("ada-laptop");
    expect(hostIdFrom("  Ada's Desktop  ")).toBe("ada-s-desktop");
    expect(hostIdFrom("MACHINE_01")).toBe("machine-01");
    expect(["", "   ", "!!!"].map(hostIdFrom)).toEqual(["this-device", "this-device", "this-device"]);
});

test("a machine named like one of the daemon's own tool servers is set apart, so its tools still mount", () => {
    expect(hostIdFrom("web")).toBe("web-device");
    expect(hostIdFrom("Code.lan")).toBe("code-device");
    expect(hostIdFrom("webby")).toBe("webby");
});
