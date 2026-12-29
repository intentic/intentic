import { join } from "node:path";
import type { RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { NeedsAction } from "@intentic/sandbox-contract/policy/needs-action";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import {
    askedHardware,
    type HardwareNeed,
    type HardwareNeeds,
    HardwareNeedsSchema,
    hardwareLacks,
    type MachineHardware,
    type Processor,
} from "@intentic/sandbox-contract/schemas/hardware-needs";
import { stateRelPath } from "../../state-paths.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";

// WHAT A COMPUTER MUST HAVE TO RUN THIS SANDBOX'S ENVIRONMENT, kept beside the overlay it belongs to and said in words
// where a machine lacks it. A runner known to lack any of it gets no work nobody placed there and refuses what is
// (runners/runner-gap.ts); a new sandbox is not made on such a computer (sandboxes/fleet-gate.ts); this sandbox's own
// lack is only told, on its Environment card and to whoever applies a definition here, since it already runs.

export const hardwareNeedsDocument = defineDocument({ path: stateRelPath(".intentic/config/environment.hardware.json"), schema: HardwareNeedsSchema });

const store = (root: string) => openDocument(hardwareNeedsDocument, join(root, hardwareNeedsDocument.path), { fallback: (): HardwareNeeds => ({}) });

/** What this environment asks of a computer; undefined when it asks for nothing. */
export const readHardwareNeeds = async (root: string): Promise<HardwareNeeds | undefined> => askedHardware(await store(root).read());

/** Replaces what is asked. */
export const writeHardwareNeeds = async (root: string, needs: HardwareNeeds): Promise<void> => {
    await store(root).update(() => askedHardware(needs) ?? {});
};

const MB = 1_048_576;

/** A runner's (or this sandbox's own) hardware: the memory is what its container may use, where it has a limit. */
export const runnerHardware = (facts: Pick<RunnerFacts, "gpus" | "memoryMb" | "memoryLimitMb" | "processor">): MachineHardware => ({
    gpus: facts.gpus?.length,
    memoryMb: facts.memoryLimitMb ?? facts.memoryMb,
    processor: facts.processor,
});

/** A connected computer's, as its Docker engine would give it to a sandbox. */
export const deviceHardware = (facts: Pick<DeviceFacts, "gpus" | "engine" | "arch">): MachineHardware => ({
    gpus: facts.gpus?.length,
    memoryMb: facts.engine === undefined ? undefined : Math.round(facts.engine.memoryBytes / MB),
    processor: facts.arch,
});

const PROCESSOR_WORDS = { x64: "an Intel or AMD processor (x64)", arm64: "an ARM processor (arm64)" } as const satisfies Record<Processor, string>;

const gigabytes = (mb: number): string => `${String(Math.round((mb / 1024) * 10) / 10)} GB`;

const WORDS = {
    gpu: ({ gpu }: HardwareNeeds) => (gpu === true ? "a GPU" : undefined),
    memoryMb: ({ memoryMb }: HardwareNeeds, machine: MachineHardware) =>
        memoryMb === undefined ? undefined : `${gigabytes(memoryMb)} of memory${machine.memoryMb === undefined ? "" : ` (it has ${gigabytes(machine.memoryMb)})`}`,
    processor: ({ processor }: HardwareNeeds) => (processor === undefined ? undefined : PROCESSOR_WORDS[processor]),
} satisfies Record<HardwareNeed, (needs: HardwareNeeds, machine: MachineHardware) => string | undefined>;

const listed = (parts: readonly string[]): string => (parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1) ?? ""}`);

/** "a GPU, 32 GB of memory and an ARM processor (arm64)"; empty for nothing asked. */
export const hardwareWords = (needs: HardwareNeeds | undefined): string =>
    needs === undefined ? "" : listed(Object.values(WORDS).flatMap((word) => word(needs, {}) ?? []));

/** What a machine is known to lack of `needs`, in the same words; undefined when nothing is. */
export const lackingHardware = (needs: HardwareNeeds | undefined, machine: MachineHardware): string | undefined => {
    const lacks = hardwareLacks(needs, machine);
    return needs === undefined || lacks.length === 0 ? undefined : listed(lacks.flatMap((need) => WORDS[need](needs, machine) ?? []));
};

/** The same as a clause after the machine's name. */
export const hardwareLackWords = (needs: HardwareNeeds | undefined, machine: MachineHardware): string | undefined => {
    const lacking = lackingHardware(needs, machine);
    return lacking === undefined ? undefined : `lacks hardware this sandbox's environment needs: ${lacking}`;
};

/** The runner card's line for a runner without the hardware, or undefined. */
export const hardwareDriftLine = (needs: HardwareNeeds | undefined, facts: RunnerFacts | undefined): NeedsAction | undefined => {
    const lack = facts === undefined ? undefined : hardwareLackWords(needs, runnerHardware(facts));
    return lack === undefined
        ? undefined
        : { subject: "Hardware", detail: `The runner ${lack}. No work is placed there while this sandbox's environment asks for it.` };
};
