import type { Capability, CapabilityKind } from "@intentic/sandbox-contract/schemas/capabilities";
import { HOST_CARD_RULE } from "../hosts/host-peer.js";
import { checks, type PeerRegistryDeps } from "./invariant.js";

/* Revocation is two calls, one on each record, and the one that matters for safety is the second. */

const fail = (message: string): never => {
    throw new Error(message);
};

// Records as the hosts door writes them (card, environment and a derived machine id, read off the id once at pairing);
// a browser's card is its id, which the same rule answers for an id with no environment.
const enrolledAs = (ids: readonly string[]) => ids.map((id) => ({ id, ...HOST_CARD_RULE.pairing(id) }));

const DOORS = { hosts: "hostHub", webexts: "webextHub", phones: "phoneHub", runners: "runnerHub" } as const;

// Every door empty but the one named.
const run = async (
    name: string,
    door: keyof typeof DOORS,
    { enrolled = [], connected = [], cards = [] }: { readonly enrolled?: readonly ReturnType<typeof enrolledAs>[number][]; readonly connected?: readonly string[]; readonly cards?: readonly [string, CapabilityKind][] },
): Promise<void> => {
    const [none, silent] = [{ list: async () => [] }, { connected: () => [] }];
    const deps: PeerRegistryDeps = {
        hosts: none,
        hostHub: silent,
        webexts: none,
        webextHub: silent,
        phones: none,
        phoneHub: silent,
        runners: none,
        runnerHub: silent,
        // Only id and kind are read; the config each kind carries is another check's subject.
        capabilities: { list: async () => cards.map(([id, kind]) => ({ id, kind, config: {} }) as unknown as Capability) },
        [door]: { list: async () => enrolled },
        [DOORS[door]]: { connected: () => connected },
    };
    const check = checks(deps).find((entry) => entry.name === name);
    if (check === undefined) {
        throw new Error(`no check named ${name}`);
    }
    await check.run({ moment: "sweep", fail });
};

test.each([
    ["live-hosts-are-enrolled", "hosts"],
    ["live-browsers-are-enrolled", "webexts"],
    ["live-phones-are-enrolled", "phones"],
    ["live-runners-are-enrolled", "runners"],
] as const)("%s names a socket the store no longer vouches for, and nothing else", async (name, door) => {
    await expect(run(name, door, { enrolled: enrolledAs(["mine", "away"]), connected: ["mine"] })).resolves.toBeUndefined();
    await expect(run(name, door, { enrolled: enrolledAs(["mine"]), connected: ["ghost", "mine"] })).rejects.toThrow(/does not hold \(ghost\)/);
});

test.each([
    ["enrolled-devices-have-cards", "hosts", "device"],
    ["enrolled-browsers-have-cards", "webexts", "webext"],
    ["enrolled-phones-have-cards", "phones", "phone"],
] as const)("%s names an enrollment no card of its own kind holds", async (name, door, kind) => {
    const enrolled = enrolledAs(["mine", "other"]);
    await expect(run(name, door, { enrolled, cards: [["mine", kind], ["other", kind]] })).resolves.toBeUndefined();
    await expect(run(name, door, { enrolled, cards: [["mine", kind], ["other", "ssh"]] })).rejects.toThrow(/no capability card \(other\)/);
});

// One card is one computer; its WSL distros enroll as `<card>::wsl:<distro>` and are withdrawn with the card.
test("a machine's other OS installs are held by the machine's card, and named when the machine has none", async () => {
    const enrolled = enrolledAs(["rig", "rig::wsl:archlinux", "gone::wsl:Ubuntu-22.04"]);
    await expect(run("enrolled-devices-have-cards", "hosts", { enrolled, cards: [["rig", "device"]] })).rejects.toThrow(
        /1 enrollment\(s\) are held by no capability card \(gone::wsl:Ubuntu-22\.04\)/,
    );
});

// ONE OS INSTALL, ONE CARD. Two cards over the same computer's same install are two grants over one agent; only ids
// the agents said count, since a derived id is its own card's by construction.
test("names a machine environment enrolled under two cards, and nothing when each card has its own", async () => {
    const enrolled = [
        { id: "rog", card: "rog", environment: "native", machineId: "m-rog-0123456789" },
        { id: "rog::wsl:Arch", card: "rog", environment: "wsl:Arch", machineId: "m-rog-0123456789" },
        ...enrolledAs(["omen", "radarsu-omen"]),
    ];
    await expect(run("one-card-per-machine-environment", "hosts", { enrolled })).resolves.toBeUndefined();
    const twice = [...enrolled, { id: "radarsu-rog", card: "radarsu-rog", environment: "native", machineId: "m-rog-0123456789" }];
    await expect(run("one-card-per-machine-environment", "hosts", { enrolled: twice })).rejects.toThrow("native of machine m-rog-0123456789 under radarsu-rog and rog");
});
