import type { LinkReading } from "../config.js";
import { linkFacts, wslMemoryLines } from "./describe.js";
import { icOverrides } from "./ic-binary.js";

// What a sandbox is told about the links this machine holds to OTHER sandboxes. Counts and an age, never addresses:
// they belong to the same owner but not to the sandbox asking, and the count is all its card needs to offer the drop.
const gone = (goneSince: number): LinkReading => ({ state: "connecting", goneSince });

// The drop removes its links from device.json and returns; the agent closes them on its next pass and the stamp follows
// within LINK_STAMP_MS. A describe in between counted the links just dropped, and the card offered the drop again.
test("counts only the links this device still holds, while the stamp still lists the ones a drop just removed", () => {
    const stamped = {
        "https://a.example": { state: "open" },
        "https://b.example": gone(1_700_000_500_000),
        "https://c.example": gone(1_700_000_000_000),
    } as const;
    expect(linkFacts(stamped, new Set(["https://a.example"]))).toEqual({ total: 1, unreachable: 0 });
    expect(linkFacts(stamped, new Set(["https://a.example", "https://b.example"]))).toEqual({
        total: 2,
        unreachable: 1,
        unreachableSince: 1_700_000_500_000,
    });
    // With no config to read, the stamp answers alone, as it always did.
    expect(linkFacts(stamped, undefined)).toEqual({ total: 3, unreachable: 2, unreachableSince: 1_700_000_000_000 });
    // An agent that has not stamped its links has said nothing, which is not "none unreachable".
    expect(linkFacts(undefined)).toBeUndefined();
});

test("the overrides shown are ic's and intentic's own, sorted, with a secret's value shown only by its length", () => {
    expect(icOverrides({ PATH: "/bin", INTENTIC_LOG_DIR: "/l", IC_URL: "http://x", INTENTIC_SETUP_TOKEN: "abcdef", ICONS: "no" })).toEqual([
        "IC_URL=http://x",
        "INTENTIC_LOG_DIR=/l",
        "INTENTIC_SETUP_TOKEN=<6 characters>",
    ]);
});

const GIB = 1024 ** 3;

// The engine runs a little under what memory= gives the VM, so only a gap past a GB is a size WSL has not taken yet.
test("describe says a new WSL VM size is not in force only while the VM still runs with more", () => {
    const wslMemory = (configuredGb: number) => ({ wslMemory: { configPath: "C:\\Users\\radar\\.wslconfig", configuredGb }, engine: { memoryBytes: 21.5 * GIB, cpus: 16 } });
    expect(wslMemoryLines(wslMemory(22))).toEqual([]);
    expect(wslMemoryLines(wslMemory(15))[0]).toContain("still runs with 21.5 GiB");
});
