import { turnBreakOf } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { type Rule, type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { WallAnswers } from "./next/conversation-next.js";
import type { Postures } from "../registry/agents-store.js";

// The answers a card's `next` is derived by (conversation-next.ts): each conversation's own, else the sandbox's, which
// the card must follow the moment Settings changes them, as the resume pass does (resume-nudges.ts). Read here once and
// again on every write, since a card is projected synchronously and the settings store answers only asynchronously. The
// sandbox's rules are followed the same way, for what a card says of its own land (land/lands-itself.ts).

type Defaults = Pick<SandboxSettings, "mode" | "turnBreaks" | "memoryPolicy" | "memoryKillPolicy" | "rules">;

/** The sandbox's settings as the registry follows them: a read that answers undefined when it failed, and every write. */
export interface WallAnswersSource {
    readonly get: () => Promise<Defaults | undefined>;
    readonly onSet: (listener: () => void) => () => void;
}

export interface WallAnswersFollower {
    // This conversation's answers: its own, else the sandbox's as last read.
    readonly of: (postures: Postures) => WallAnswers;
    // The sandbox's rules as last read.
    readonly rules: () => readonly Rule[];
    // Reads the sandbox's now, and again on every write, calling `changed` once a write's answers are in.
    readonly follow: (changed: () => void) => Promise<void>;
}

// The answers to a limit, an outage and a stop follow the mode unless the owner set one apart (sandbox-mode.ts turnBreakOf).
const answersIn = (settings: Defaults): WallAnswers => ({
    limit: turnBreakOf(settings, "limit"),
    outage: turnBreakOf(settings, "outage"),
    stopped: turnBreakOf(settings, "stopped"),
    memory: settings.memoryPolicy,
    memoryKill: settings.memoryKillPolicy,
});

// Without a source (a fixture), the schema's own defaults answer, as an unwritten settings file does.
export const wallAnswersFollower = (source: WallAnswersSource | undefined): WallAnswersFollower => {
    const unwritten = SandboxSettingsSchema.parse({});
    let sandbox = answersIn(unwritten);
    let rules: readonly Rule[] = unwritten.rules;
    const read = async (): Promise<void> => {
        const settings = await source?.get();
        if (settings !== undefined) {
            sandbox = answersIn(settings);
            rules = settings.rules;
        }
    };
    return {
        of: (postures) => ({
            limit: postures.limit ?? sandbox.limit,
            outage: postures.outage ?? sandbox.outage,
            stopped: postures.stopped ?? sandbox.stopped,
            memory: postures.memory ?? sandbox.memory,
            memoryKill: postures.memoryKill ?? sandbox.memoryKill,
        }),
        rules: () => rules,
        follow: async (changed) => {
            await read();
            source?.onSet(() => void read().then(changed));
        },
    };
};
