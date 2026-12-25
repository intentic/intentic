import type { UpgradeOutcome } from "../upgrade.js";
import { machineTarget, type MachineIo, skippedRefusal, upgradeMachine } from "./machine-upgrade.js";

// A side already ahead pulls the rest up to it; 0.0.0 marks a build from source, which never sets the machine's target.
it.each([
    ["1.305.0", ["1.304.0", "1.303.0"], "1.305.0"],
    ["1.304.0", ["1.304.0", "1.306.0"], "1.306.0"],
    [undefined, ["1.304.0", undefined, "1.305.1"], "1.305.1"],
    [undefined, ["0.0.0"], undefined],
    ["1.305.0", ["0.0.0"], "1.305.0"],
    [undefined, [], undefined],
])("with %s published and sides on %j, the target is %s", (published, sides, target) => {
    expect(machineTarget(published, sides)).toBe(target);
});

// An agent that crash-looped here was rolled back (agent-trial.ts); moving this side onto it again would loop.
it("refuses exactly the release this environment rolled back from, unless forced", () => {
    const config = { skippedAgent: { version: "1.305.0", at: Date.UTC(2026, 8, 20) } };
    expect(skippedRefusal(config, "1.305.0", false)).toContain("1.305.0");
    expect(skippedRefusal(config, "1.306.0", false)).toBeUndefined();
    expect(skippedRefusal(config, "1.305.0", true)).toBeUndefined();
});

// A stand-in PC: every call is recorded in order, so the tests read as the transcript of one upgrade.
const machine = (overrides: Partial<MachineIo> = {}, versions: Readonly<Record<string, string | undefined>> = {}) => {
    const calls: string[] = [];
    const io: MachineIo = {
        leg: undefined,
        windowsRoot: async () => undefined,
        delegate: (agent, args) => {
            calls.push(`delegate ${agent} ${args.join(" ")}`);
            return 0;
        },
        children: async () => ["archlinux", "Ubuntu"],
        published: async () => {
            calls.push("published");
            return "1.305.0";
        },
        installedHere: () => "1.304.0",
        installedIn: async (distro) => versions[distro] ?? "1.304.0",
        upgradeIn: async (distro, target) => {
            calls.push(`leg ${distro} → ${target}`);
            return true;
        },
        upgradeHere: async (target): Promise<UpgradeOutcome> => {
            calls.push(`here → ${target}`);
            return { kind: "upgraded", from: "1.304.0", to: target };
        },
        recorded: async (failed) => {
            calls.push(`recorded ${failed ?? "success"}`);
        },
        ...overrides,
    };
    return { io, calls };
};

const run = async (io: MachineIo, ask = { force: false, level: false }): Promise<boolean> => await upgradeMachine(io, ask, () => undefined);

describe("upgradeMachine", () => {
    // Each side ends on one release, and the side that was asked goes last: its restart ends the stream a sandbox reads.
    it("brings every distro and then this side to one release", async () => {
        const { io, calls } = machine();
        expect(await run(io)).toBe(true);
        expect(calls).toEqual(["published", "leg archlinux → 1.305.0", "leg Ubuntu → 1.305.0", "here → 1.305.0", "recorded success"]);
    });

    // The distro that was asked never upgrades only itself: the Windows side does the whole PC, this distro included.
    it("hands the job to the Windows side when it runs inside a distro that has one", async () => {
        const { io, calls } = machine({ windowsRoot: async () => "/mnt/c/Users/a/.intentic/machine/bin/intentic-machine.exe" });
        expect(await run(io, { force: true, level: false })).toBe(true);
        expect(calls).toEqual(["delegate /mnt/c/Users/a/.intentic/machine/bin/intentic-machine.exe upgrade --force"]);
    });

    it("upgrades only itself, to exactly the release it was handed, when it is one leg of a machine-wide upgrade", async () => {
        const { io, calls } = machine({ leg: "1.305.0" });
        expect(await run(io)).toBe(true);
        expect(calls).toEqual(["here → 1.305.0"]);
    });

    // A side that could not land is the machine not landing: the target is remembered so the tick backs off from it.
    it("reports a failed side, finishes the rest, and records the target for the tick to back off from", async () => {
        const { io, calls } = machine({
            upgradeIn: async (distro, target) => {
                calls.push(`leg ${distro} → ${target}`);
                return distro !== "archlinux";
            },
        });
        expect(await run(io)).toBe(false);
        expect(calls).toContain("leg Ubuntu → 1.305.0");
        expect(calls).toContain("here → 1.305.0");
        expect(calls.at(-1)).toBe("recorded 1.305.0");
    });
});
