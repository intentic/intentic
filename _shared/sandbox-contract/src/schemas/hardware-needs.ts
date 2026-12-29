import { z } from "zod";
import { OffloadNeedsSchema } from "./offload.js";

// WHAT A COMPUTER MUST HAVE TO RUN THIS SANDBOX'S ENVIRONMENT (2026-12-29): the one part of an environment no image can
// carry. Said beside the overlay (.intentic/config/environment.hardware.json, `environment hardware`) and in a
// sandbox.toml's `[environment.hardware]`, in the words a heavy command already asks a machine by (OffloadNeedsSchema),
// plus the processor its programs are built for. Memory is the machine's size, never what it has free this minute. Strict,
// so a need this build cannot check is refused rather than dropped, which would read as met.

// The processor types an image is published for, as Node names them.
export const ProcessorSchema = z.enum(["x64", "arm64"]);
export type Processor = z.infer<typeof ProcessorSchema>;

export const HardwareNeedsSchema = z.strictObject({ ...OffloadNeedsSchema.shape, processor: ProcessorSchema.optional() });
export type HardwareNeeds = z.infer<typeof HardwareNeedsSchema>;

/** One need, by its name in {@link HardwareNeedsSchema}. */
export const HardwareNeedSchema = z.enum(["gpu", "memoryMb", "processor"]);
export type HardwareNeed = z.infer<typeof HardwareNeedSchema>;

/**
 * What an environment needs (an empty object asks for nothing), and which of it the sandbox does not have where it runs
 * now ({@link HardwareNeedSchema}). Read leniently, unlike an ask: a need only a newer daemon knows never fails an older
 * reader.
 */
export const EnvironmentHardwareSchema = z.object({
    needs: z.object(HardwareNeedsSchema.shape),
    lacks: z.array(z.string()),
});
export type EnvironmentHardware = z.infer<typeof EnvironmentHardwareSchema>;

/** What is known of a computer; a field left out is one it did not say. */
export interface MachineHardware {
    readonly gpus?: number | undefined;
    readonly memoryMb?: number | undefined;
    // As the machine spells it (`x64`, `x86_64`, `amd64`).
    readonly processor?: string | undefined;
}

// A 32 GB computer reads as 31-point-something: its firmware and kernel keep some for themselves.
const MEMORY_SLACK = 0.93;

const PROCESSOR_NAMES: Readonly<Record<string, Processor>> = { x64: "x64", x86_64: "x64", amd64: "x64", arm64: "arm64", aarch64: "arm64" };

/** The needs that ask for something, so an empty table, an absent one and `gpu = false` are one answer: undefined. */
export const askedHardware = (needs: HardwareNeeds | undefined): HardwareNeeds | undefined => {
    const asked = Object.fromEntries(Object.entries(needs ?? {}).filter(([, value]) => value !== undefined && value !== false));
    return Object.keys(asked).length === 0 ? undefined : asked;
};

/** The needs a computer is known not to meet. What it did not say holds nothing back. */
export const hardwareLacks = (needs: HardwareNeeds | undefined, machine: MachineHardware): HardwareNeed[] => {
    const { gpu, memoryMb, processor } = needs ?? {};
    const theirs = machine.processor === undefined ? undefined : PROCESSOR_NAMES[machine.processor.toLowerCase()];
    return [
        ...(gpu === true && machine.gpus === 0 ? (["gpu"] as const) : []),
        ...(memoryMb !== undefined && machine.memoryMb !== undefined && machine.memoryMb < memoryMb * MEMORY_SLACK ? (["memoryMb"] as const) : []),
        ...(processor !== undefined && theirs !== undefined && theirs !== processor ? (["processor"] as const) : []),
    ];
};
