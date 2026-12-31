// THE PARTS OF THE SANDBOX BEING REBUILT (2026-12-31), after the reliability architecture the workspace keeps in its research.
// Everything on main is released to every sandbox within hours, and these parts hold people's work, so each landed
// switched off beside what it replaces. They went on together on 2026-12-31, once the fault suite (_tools/e2e/faults) and
// the budget (_tools/perf, sandbox-budgets.ts) held with all of them. What each replaced stays for some releases as the
// way back; then a part loses its line here and that code, and this file goes with the last.

export const REBUILT_PARTS = [
    // The conversation database in memory, written by a thread of its own (part 1).
    "store-thread",
    // The extension host that finds the guilty extension and runs the connector gateways (part 2).
    "extension-threads",
    // Agents held outside the daemon's process group (part 3).
    "held-agents",
    // The same for the engines that are not Claude Code; needs held-agents as well.
    "held-engines",
    // Files served beside the daemon (part 4).
    "filesd",
    // Areas that open on their own (part 5).
    "boot-areas",
    // A release switched to inside the running container (part 6).
    "switch-in-place",
] as const;

export type RebuiltPart = (typeof REBUILT_PARTS)[number];

// On in every released sandbox: all but what is still being built.
const ON: readonly RebuiltPart[] = REBUILT_PARTS.filter((part) => part !== "held-engines");

// Comma-separated: `-<part>` keeps one off, `none` every one but those named, `<part>` or `all` switches on what is off by
// default. For tests, the fault suite and going back in one sandbox: `docker run -e INTENTIC_REBUILT_PARTS=-filesd`.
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
    return parts.includes("all") || parts.includes(part) || (on.includes(part) && !parts.includes("none"));
};
