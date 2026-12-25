import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { CapabilitiesStore } from "../capabilities/capabilities-store.js";
import { checks } from "./invariant.js";

// The routing check is the safety property of the subsystem, tested against real `ip route show table main` output.

const MAIN_TABLE = `default via 172.17.0.1 dev eth0
172.17.0.0/16 dev eth0 proto kernel scope link src 172.17.0.2
`;

const berlin = { id: "berlin", kind: "exit", config: { provider: "tor", autoStart: "off" } } as Capability;

const failureOver = async (capabilities: Capability[], mainRoutes: string): Promise<string | undefined> => {
    const store = { list: async () => capabilities } as unknown as CapabilitiesStore;
    const check = checks({ capabilities: store, mainRoutes: async () => mainRoutes }).find(({ name }) => name === "no-exit-route-in-the-main-table");
    let failure: string | undefined;
    const fail = (message: string): never => {
        failure = message;
        throw new Error(message);
    };
    await Promise.resolve(check?.run({ moment: "sweep", fail })).catch(() => undefined);
    return failure;
};

test("an exit that leaked into the main table is reported by its interface", async () => {
    expect(await failureOver([berlin], `${MAIN_TABLE}default dev xberlin scope link\n`)).toContain(`xberlin (exit "berlin")`);
});

test.each([
    ["a clean table", [berlin], MAIN_TABLE],
    ["another interface sharing the name's start", [berlin], `${MAIN_TABLE}10.0.0.0/8 dev wg0 scope link\n192.168.0.0/16 dev xberlinX scope link\n`],
    ["no exits configured", [], `${MAIN_TABLE}default dev xberlin\n`],
    ["a routing table nobody could read", [berlin], ""],
])("%s is no violation", async (_name, capabilities, table) => {
    expect(await failureOver(capabilities, table)).toBeUndefined();
});
