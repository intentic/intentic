import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { hardwareDriftLine, hardwareNeedsDocument, readHardwareNeeds, writeHardwareNeeds } from "../environment/hardware/hardware-needs.js";
import { parentNixForTest } from "../environment/nix/nix-runner-gap.js";
import { runnersLacking } from "./runner-gap.js";

// What this sandbox's environment asks of a computer, from the file it is kept in to the runners it holds back.

let root = "";
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "runner-gap-"));
    parentNixForTest(async () => undefined);
});
afterEach(async () => {
    parentNixForTest(undefined);
    await rm(root, { recursive: true, force: true });
});

const facts = (over: Partial<RunnerFacts> = {}): RunnerFacts => ({ cpus: 8, memoryMb: 65_536, freeDiskMb: 100_000, load: 0.1, gpus: [{ name: "RTX", memoryMb: 12_288 }], processor: "x64", ...over });

it("holds back the runners known to lack the hardware, each with what it lacks", async () => {
    await writeHardwareNeeds(root, { gpu: true, memoryMb: 32_768, processor: "x64" });
    const lacking = await runnersLacking(root, [
        { id: "rig", facts: facts() },
        // A runner's container may use less than its computer has.
        { id: "capped", facts: facts({ memoryLimitMb: 22_528 }) },
        { id: "pi", facts: facts({ gpus: [], processor: "arm64" }) },
        // Older than the questions, or not measured yet: nothing is known to be missing.
        { id: "old", facts: { cpus: 8, memoryMb: 65_536, freeDiskMb: 1, load: 0 } },
        { id: "asleep" },
    ]);
    expect(Object.fromEntries(lacking)).toEqual({
        capped: "lacks hardware this sandbox's environment needs: 32 GB of memory (it has 22 GB)",
        pi: "lacks hardware this sandbox's environment needs: a GPU and an Intel or AMD processor (x64)",
    });
    expect(hardwareDriftLine(await readHardwareNeeds(root), facts({ gpus: [] }))).toMatchObject({ subject: "Hardware", detail: expect.stringContaining("a GPU") });
    expect(hardwareDriftLine(await readHardwareNeeds(root), facts())).toBeUndefined();
});

it("says a missing tool beside missing hardware, and holds nothing back once neither is asked for", async () => {
    parentNixForTest(async () => ["fd"]);
    await writeHardwareNeeds(root, { gpu: true });
    const runners = [{ id: "pi", facts: facts({ gpus: [], nixPackages: [] }) }];
    expect((await runnersLacking(root, runners)).get("pi")).toBe(
        "lacks hardware this sandbox's environment needs: a GPU, and has no Nix profile, so it lacks this sandbox's Nix package fd",
    );
    parentNixForTest(async () => undefined);
    await writeHardwareNeeds(root, { gpu: false });
    expect(JSON.parse(await readFile(join(root, hardwareNeedsDocument.path), "utf8"))).toEqual({});
    expect((await runnersLacking(root, runners)).size).toBe(0);
});
