import { z } from "zod";

/* HOW A SANDBOX IS SET UP (`POST /sandbox/configuration`, 2026-12-25). The daily usage summary (usage-schemas.ts) says what
   a sandbox used; nothing said what it runs on or how its owner set it, so a default nobody touched and a choice most
   people make read the same. A sandbox whose owner left `productAnalytics` on sends this once it is first registered with
   its platform, and again when something in it changes, so one that is used for a single day is counted too. The platform
   forwards it to its product analytics as one event under the sandbox's analytics id (api usage/).

   WORDS INTENTIC DEFINES, SWITCHES, WHOLE NUMBERS AND ROUNDED SIZES, NOTHING ELSE. No name, text, path, address or time
   zone. The daemon decides what is read (product-usage/configuration.ts); the schema here bounds the shape. A value is a
   slug rather than a member of its set, so a sandbox newer than its platform is still heard. */

// A member of a closed set: a mode, a posture, an engine, a guardrail's answer.
const WordSchema = z.string().regex(/^[a-z][A-Za-z0-9-]{0,39}$/u);
// A setting, by its place in the sandbox's settings (`gpu.shells`), or a guardrail use case's id (`sandbox.commands`).
const NameSchema = z.string().regex(/^[a-z][A-Za-z0-9]{0,39}(\.[a-z][A-Za-z0-9]{0,39})?$/u);
const MAX_NAMES = 100;
const byName = <V extends z.ZodType>(value: V) =>
    z.record(NameSchema, value).refine((named) => Object.keys(named).length <= MAX_NAMES, { message: `at most ${MAX_NAMES} names` });
// A size in GB, rounded by the sandbox to one of CONFIGURATION_SIZES_GB before it leaves.
const SizeGbSchema = z.number().int().positive().max(1_048_576);

/** The sizes a machine's memory and disk are rounded to: what machines are sold with, never a machine's own exact figure. */
export const CONFIGURATION_SIZES_GB = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768, 1024, 2048, 4096, 8192, 16384] as const;

export const SandboxConfigurationSchema = z.strictObject({
    // The daemon's version (semver). A new version alone is no change, so it sends nothing.
    version: z.string().max(80),
    machine: z.strictObject({
        // What the sandbox was set up from: `windows`, `macos`, `linux`, `wsl` (a distro's own shell), or `other`.
        os: WordSchema,
        // The container engine: `dockerDesktop`, `intentic`, `own`, `native`, or `other`.
        engine: WordSchema,
        // The cores the sandbox may use, its quota counted.
        cores: z.number().int().positive().max(4096),
        // The memory the sandbox may use: its container's cap, else all its kernel has.
        memoryGb: SizeGbSchema,
        // All the memory its kernel has: the machine's own on Linux, the engine's virtual machine's on Windows and macOS.
        kernelMemoryGb: SizeGbSchema,
        // The Windows PC's own memory, where that PC is connected to the sandbox and has said so.
        pcMemoryGb: SizeGbSchema.optional(),
        // The disk under the workspace; left out on Windows and macOS, where a container sees only a virtual one.
        diskGb: SizeGbSchema.optional(),
        // Whether the sandbox was given a GPU.
        gpu: z.boolean(),
    }),
    guardrails: z.strictObject({
        posture: WordSchema,
        // The use cases the owner answered apart from the posture, with their answer.
        useCases: byName(WordSchema),
        // How many single items (one secret, one device, one provider) have an answer of their own, never which.
        items: z.number().int().nonnegative().max(100_000),
    }),
    privacyShield: WordSchema,
    // The settings that are a switch, a choice from a fixed list or a number.
    settings: byName(z.union([z.boolean(), z.number().int().nonnegative().max(1_000_000), WordSchema])),
    // Which of those differ from the default this version ships: a value alone cannot tell a choice from a default.
    changed: z.array(NameSchema).max(MAX_NAMES),
});
export type SandboxConfiguration = z.infer<typeof SandboxConfigurationSchema>;
