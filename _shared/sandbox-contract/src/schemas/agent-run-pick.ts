import { z } from "zod";

// THE MODEL A PERSON PICKED FOR ONE RUN, apart from agent.ts, which re-exports all of it. An extension's backend parses
// its presses with this one schema and bundles whatever comes with it: from agent.ts that was every turn schema, and with
// agents.ts behind fix-stance.ts (awaitsWake, agent-next.ts) 61 modules, 500 KB of a committed bundle (2026-12-24). So
// nothing is imported here but zod.

// The harness (agentic loop) a turn runs on, orthogonal to the provider. `native` is an alias for whichever loop the
// provider runs by default; every other value names a loop outright. `vendor` is the provider's own agent where that is
// none of the named host loops (Cursor's SDK, the Devin CLI, an installed ACP agent). Which loops a provider offers is
// its row's `loops` (models/provider-specs.ts); values are only ever appended, since stored turns and pins carry them.
export const AgentHarnessSchema = z.enum(["native", "claude-code", "codex", "opencode", "pi", "muse", "vendor"]);
export type AgentHarness = z.infer<typeof AgentHarnessSchema>;
// A loop named outright, as a provider row offers it; `native` only ever resolves to one of these (loopOf).
export type AgentLoop = Exclude<AgentHarness, "native">;
/* A MODEL CHOSEN FOR ONE SURFACE-STARTED RUN, what the caret on the shared run button (<AgentRunButton>) sends along with the click that starts it. */
export const AgentRunPickSchema = z
    .object({
        agent: z.string().min(1).describe("Which provider."),
        model: z
            .string()
            .min(1)
            .describe("Which of its models. Both or neither, because a model name only means anything to the provider that serves it."),
        account: z
            .string()
            .optional()
            .describe(
                "Which connected account of that provider pays, by its daemon-minted id. Leave it out to take whichever account can serve with the most room.",
            ),
        harness: AgentHarnessSchema.optional().describe("Which agentic loop runs it. Leave it out to use the provider's own."),
        effort: z
            .string()
            .optional()
            .describe("How hard that model should think, where it offers a choice. Leave it out to take the model's own default."),
        thinking: z.boolean().optional().describe("Whether this model reasons before it answers, where that is a choice it offers."),
        fast: z.boolean().optional().describe("Ask for this model's work at a higher rate for a higher price. A request rather than a promise."),
    })
    .optional();
export type AgentRunPick = z.infer<typeof AgentRunPickSchema>;
/* THE PICK A RUN BUTTON HOLDS, AS THE WIRE SPELLS IT. */
export const runPickOf = (choice: {
    readonly provider: string;
    readonly model: string;
    readonly account?: string | undefined;
    readonly harness?: string | undefined;
    readonly effort?: string | undefined;
    readonly thinking?: boolean | undefined;
    readonly fast?: boolean | undefined;
}): NonNullable<AgentRunPick> => ({
    agent: choice.provider,
    model: choice.model,
    ...(choice.account === undefined ? {} : { account: choice.account }),
    ...(choice.harness === undefined ? {} : { harness: choice.harness as AgentHarness }),
    ...(choice.effort === undefined ? {} : { effort: choice.effort }),
    ...(choice.thinking === undefined ? {} : { thinking: choice.thinking }),
    ...(choice.fast === undefined ? {} : { fast: choice.fast }),
});
