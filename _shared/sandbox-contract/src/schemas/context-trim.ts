// context-trim: what a turn was sent without, for a window too small for a full one or a harness profile that carries less
import { z } from "zod";
import type { SandboxNotice } from "../events/sandbox-notice.js";
import { HARNESS_PROFILE_SETTINGS, type HarnessProfile, HarnessProfileSchema } from "../models/harness/harness-profile.js";

// The only disclosure of a note that never rode; without it a turn runs thinner and nothing on screen says why.
export const ContextTrimSchema = z.object({
    window: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("The window that decided it, in tokens, as the model's server declared it. Absent where the harness profile alone did."),
    omitted: z
        .array(z.string())
        .describe("What was left out, under the same label the chat would have drawn it with, in the order a full turn would have read them."),
    base: z
        .boolean()
        .describe(
            "Whether the agent loop's own base instructions were swapped for a short prompt as well, which only a replacing runtime can do.",
        ),
    profile: HarnessProfileSchema.optional().describe(
        "The harness profile the turn ran on, where it is not the full one. Absent on a turn only its window thinned, and from a daemon that predates profiles.",
    ),
});
export type ContextTrim = z.infer<typeof ContextTrimSchema>;

// 16k, 32k; a server's own odd number spelled out in full.
const windowLabel = (tokens: number): string => (tokens % 1024 === 0 ? `${tokens / 1024}k` : tokens.toLocaleString("en-US"));

type ContextTrimParams = Extract<SandboxNotice, { code: "contextTrim" }>["params"];

/** The trim's notice by code and facts, for a reader that words it in its own language. */
export const contextTrimNotice = ({ window, omitted, base, profile }: ContextTrim): Extract<SandboxNotice, { code: "contextTrim" }> => ({
    code: "contextTrim",
    params: {
        ...(window === undefined ? undefined : { window: windowLabel(window) }),
        ...(omitted.length === 0 ? undefined : { omitted: omitted.join(`, `) }),
        base,
        ...(profile === undefined ? undefined : { profile }),
    },
});

// How the line opens: the profile by the name the editor gives it, the window where one decided, or both.
const opening = (profile: HarnessProfile | undefined, window: string | undefined): string => {
    if (profile === undefined || profile === "strong") {
        return window === undefined ? `Sent thin` : `Sent thin for the ${window} window`;
    }
    const harness = `Ran as ${HARNESS_PROFILE_SETTINGS[profile].label}`;
    return window === undefined ? harness : `${harness} for the ${window} window`;
};

/** The line from a notice's own params, for a reader holding only those (the editor, before its catalog words a profile). */
export const contextTrimWords = ({ window, omitted, base, profile }: ContextTrimParams): string => {
    const swapped = base ? `; base prompt shortened` : ``;
    const left = omitted === undefined ? `` : `, without ${omitted}`;
    return `${opening(profile, window)}${left}${swapped}; workspace rules kept.`;
};

// The closing clause is load-bearing: without it the row reads as "my AGENTS.md may not have arrived".
export const contextTrimLine = (trim: ContextTrim): string => contextTrimWords(contextTrimNotice(trim).params);
