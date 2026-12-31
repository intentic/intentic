// THE PARTS OF THE SANDBOX BEING REBUILT (2026-12-31), after the reliability architecture the workspace keeps in its research.
// Everything on main is released to every sandbox within hours, and these parts hold people's work, so each lands
// switched off beside what it replaces and is switched on once the fault suite (_tools/e2e/faults) passes with all of
// them together. A part that stays on for good loses its line here and the code it replaced; this file goes with the last.

export const REBUILT_PARTS = [
    // The conversation database in memory, written by a thread of its own (part 1).
    "store-thread",
    // The extension host that finds the guilty extension and runs the connector gateways (part 2).
    "extension-threads",
    // Agents held outside the daemon's process group (part 3).
    "held-agents",
    // Files served beside the daemon (part 4).
    "filesd",
    // Areas that open on their own (part 5).
    "boot-areas",
    // A release switched to inside the running container (part 6).
    "switch-in-place",
] as const;

export type RebuiltPart = (typeof REBUILT_PARTS)[number];

// On in every released sandbox.
const ON: readonly RebuiltPart[] = [];

// Comma-separated parts to switch on as well, `all` for every one, `-<part>` to keep one off that is on by default. For
// tests, the fault suite and trying one sandbox: `docker run -e INTENTIC_REBUILT_PARTS=all`.
const REBUILT_PARTS_ENV = "INTENTIC_REBUILT_PARTS";

const named = (value: string | undefined): readonly string[] =>
    (value ?? "")
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part !== "");

/** Whether this daemon runs the rebuilt `part`. Asked as a part starts and kept for the life of the process. */
export const rebuilt = (part: RebuiltPart, asked: string | undefined = process.env[REBUILT_PARTS_ENV], on: readonly RebuiltPart[] = ON): boolean => {
    const parts = named(asked);
    if (parts.includes(`-${part}`)) {
        return false;
    }
    return parts.includes("all") || parts.includes(part) || on.includes(part);
};
