import { askedHardware, type HardwareNeed, type HardwareNeeds, HardwareNeedsSchema, hardwareLacks, type MachineHardware } from "./hardware-needs.js";

const NEEDS: HardwareNeeds = { gpu: true, memoryMb: 32_768, processor: "x64" };

test.each<[string, MachineHardware, HardwareNeed[]]>([
    ["has all of it", { gpus: 1, memoryMb: 65_536, processor: "x64" }, []],
    ["has none of it", { gpus: 0, memoryMb: 16_384, processor: "arm64" }, ["gpu", "memoryMb", "processor"]],
    // What a machine did not say holds nothing back: a runner or an agent older than the question.
    ["said nothing of itself", {}, []],
    // Sold as 32 GB, read as 31.2: its firmware and kernel keep the rest.
    ["is the size asked for, less what its system keeps", { gpus: 1, memoryMb: 31_950, processor: "x64" }, []],
    ["spells its processor as its own system does", { gpus: 1, memoryMb: 65_536, processor: "x86_64" }, []],
    ["spells another processor so", { gpus: 1, memoryMb: 65_536, processor: "aarch64" }, ["processor"]],
])("a computer that %s", (_what, machine, lacks) => {
    expect(hardwareLacks(NEEDS, machine)).toEqual(lacks);
    expect(hardwareLacks(undefined, machine)).toEqual([]);
});

test("an empty ask is no ask, and one this build cannot check is refused rather than dropped", () => {
    expect(askedHardware({ gpu: false })).toBeUndefined();
    expect(askedHardware({})).toBeUndefined();
    expect(askedHardware({ gpu: false, memoryMb: 1024 })).toEqual({ memoryMb: 1024 });
    expect(HardwareNeedsSchema.safeParse({ tpu: true }).success).toBe(false);
    expect(HardwareNeedsSchema.safeParse({ processor: "sparc" }).success).toBe(false);
});
