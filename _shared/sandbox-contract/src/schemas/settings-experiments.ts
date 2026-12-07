import { z } from "zod";

// Agent experiments share conversation-stable arms; the sandbox settings schema owns their persisted shape.
export const claudeExperimentSettings = {
    // Claude Code turns itself out of tool search whenever its base URL is not Anthropic's own host, and the privacy
    // shield's gateway is a loopback address, so every shielded native Claude turn paid every MCP tool's schema on every
    // call (2026-10-18: a median 83k-token prompt before the first tool ran). The gateway forwards `tool_reference`
    // blocks and the beta header untouched, so this asks for it by name. Native Claude only: a translator or minted
    // endpoint may not speak the beta.
    toolSearch: z
        .boolean()
        .default(true)
        .describe(
            "Load the schemas of connected tools (browsers, devices, accounts, phones) only when the agent looks one up, instead of sending all of them with every request. The tools the agent leans on every turn stay loaded. Applies to Claude models on the Claude Code loop.",
        ),
    // Both arms set the CLI's switch explicitly, so a shielded turn and an unshielded one compare the same two things.
    // Measured and closed on 2026-10-26: Opus 5.5 turns on this loop, 273 deferred against 272 loaded over the same days
    // (10-18 to 10-26), opened at 52k prompt tokens against 110k, read 120k cached tokens per model call against 194k and
    // cost $0.055 a call against $0.072 ($5.03 a turn against $7.81 on average). Nothing is held out by default now; an
    // owner who wants the comparison back sets a share here.
    toolSearchHoldout: z
        .number()
        .min(0)
        .max(1)
        .default(0)
        .describe(
            "What share of conversations to run with every tool loaded up front, so the two can be compared. Whole conversations rather than individual turns, because switching mid-conversation would rewrite the prompt the cache holds.",
        ),
    // Until 2026-10-18 this switch was read by nothing. The guidance paragraphs whose condition moves between turns (who
    // is watching, which of the owner's machines, browsers and phones are online) sat in the system block, so each move
    // rewrote the whole conversation to the provider's cache, and where Claude Code records a session's system prompt
    // once the move never reached the model. Now they ride the turn's message, said when they changed.
    stableSystemPrompt: z
        .boolean()
        .default(true)
        .describe(
            "Keep the instructions identical between turns so the provider can cache them, saying what changes between turns (who is watching, which of your computers, browsers and phones are connected) on the message instead, and only when it changed. Applies to the Claude Code loop.",
        ),
    stableSystemPromptHoldout: z
        .number()
        .min(0)
        .max(1)
        .default(0.5)
        .describe(
            "What share of conversations to run with those changing paragraphs kept in the instructions, so the two can be compared. Whole conversations rather than individual turns, because moving them mid-conversation would itself rewrite the cached prompt.",
        ),
    // Measured per tool from 2026-11-30: the daemon's own servers (`subagents`, `ui`, `code`, `watch`) put all 20 of their
    // tools in every request of a native Claude turn, about 38.5K characters of schema, where Claude Code's own ToolSearch
    // could load most of them on demand. Kept: spawn and wait for a turn that may delegate, `code.run`, and the question
    // card (the built-in AskUserQuestion is routed onto it). A whole-block lean guidance A/B lost before (guidance.ts), so
    // this is held out rather than assumed.
    toolHotSet: z
        .boolean()
        .default(true)
        .describe(
            "Keep only the agent's most used Intentic tools (starting and waiting on subagents, running code, asking you a question) loaded in every request, and load the rest (pages, watches, subagent steering) when the agent looks one up. Applies to Claude models on the Claude Code loop with on-demand tools on.",
        ),
    toolHotSetHoldout: z
        .number()
        .min(0)
        .max(1)
        .default(0.5)
        .describe(
            "What share of conversations to run with every Intentic tool loaded up front, so the two can be compared. Whole conversations rather than individual turns, because switching mid-conversation would rewrite the prompt the cache holds.",
        ),
    // 2026-12-01: the guidance block was about 12-13K characters of every request, and five of its paragraphs (the
    // browsers, an app attached through them, the desktop, the daemon's records, the terminal hand-off: about 4.3K) are
    // about mounted capabilities most turns never touch. Held out by conversation rather than assumed: a whole-block short
    // form lost before (+79% calls to the edited file, +44% cost; guidance.ts), so each moved paragraph is measured.
    guidanceOnDemand: z
        .boolean()
        .default(true)
        .describe(
            "Say the agent's rarely needed capabilities (its browsers, the desktop, an Electron app, the sandbox's own records, handing you a terminal prompt, your computers, your own browser, their sound and cameras) in one line each, and have it read the full instructions from the intentic skill when it uses one. Applies to the Claude Code loop.",
        ),
    guidanceOnDemandHoldout: z
        .number()
        .min(0)
        .max(1)
        .default(0.5)
        .describe(
            "What share of conversations to run with those instructions in full, so the two can be compared. Whole conversations rather than individual turns, because changing them mid-conversation would rewrite the prompt the cache holds.",
        ),
    // 2026-12-07, after FreeHand (arXiv 2612.02442): its whole model-facing prefix is ~0.35K tokens describing the setup
    // with no rules, and on frontier models it beat the product presets; product-style rules made a model refuse a
    // harmless task and halted one it finished alone. The guidance block is about 10-20K characters on top of Claude
    // Code's own. Only where nobody reads along and the model is frontier tier (models/model-order.ts): the paper found the order
    // reverses on weaker models, and a whole-block short form for every turn lost before (guidance.ts).
    guidanceLean: z
        .boolean()
        .default(true)
        .describe(
            "Give turns nobody reads along (automations, scheduled runs, subagents) on a frontier model a short guidance block that describes the sandbox and leaves out the rules on how to work, such as keeping a checklist or asking on a card. Safety rules and your own settings stay.",
        ),
    guidanceLeanHoldout: z
        .number()
        .min(0)
        .max(1)
        .default(0.5)
        .describe(
            "What share of conversations to run with the full guidance block on those turns, so the two can be compared. Whole conversations rather than individual turns, because changing it mid-conversation would rewrite the prompt the cache holds.",
        ),
    // 2026-12-07, from Microsoft's FreeHand harness (arXiv 2612.02442): nothing told the model how full its context was,
    // what the turn had cost or how long it had run, though the daemon tracks all three. A line after each tool result
    // says them (run/harness/meter-line.ts); held out by conversation to see whether knowing changes how a turn spends.
    meterLine: z
        .boolean()
        .default(true)
        .describe(
            "After each tool result, tell the agent in one short line how full its context is against the model's window, what the turn has spent so far and how many minutes it has run. Applies to the Claude Code loop, its subagents and unattended turns included.",
        ),
    meterLineHoldout: z
        .number()
        .min(0)
        .max(1)
        .default(0.5)
        .describe(
            "What share of conversations to run without that line, so the two can be compared. Whole conversations rather than individual turns, so a conversation's turns all read alike.",
        ),
    coldTrim: z
        .boolean()
        .default(true)
        .describe(
            "Resume large Claude Code conversations with older tool output cleared once their prompt cache has expired. Keeps the conversation and tool calls, with directions to recover cleared output, and shows a trim notice.",
        ),
    coldTrimHoldout: z
        .number()
        .min(0)
        .max(1)
        .default(0.5)
        .describe(
            "What share of conversations to resume whole when their cache is cold, so opening prompt size and failed tool calls can be compared. Whole conversations keep the same arm across follow-up turns.",
        ),
    // FreeHand (arXiv 2612.02442) let models edit their own transcript and they did, in 58-92% of tasks, with one matched
    // task peaking at 48.7K tokens against an uncompacted loop's 241.6K. Within a turn the CLI's own compaction is all a
    // Claude Code turn had: 6 Long-Horizon Terminal-Bench tasks read 134M input tokens with no compaction at all.
    contextPrune: z
        .boolean()
        .default(true)
        .describe(
            "Offer the agent a tool that clears tool results it no longer needs from its own context, leaving a note of its own in their place; the conversation goes on from a trimmed copy. Applies to the Claude Code loop.",
        ),
    contextPruneHoldout: z
        .number()
        .min(0)
        .max(1)
        .default(0.5)
        .describe(
            "What share of conversations to run without that tool, so the two can be compared. Whole conversations rather than individual turns, because adding or removing a tool rewrites the prompt the cache holds.",
        ),
    coldTrimMinTokens: z
        .number()
        .int()
        .min(0)
        .default(100_000)
        .describe(
            "How many measured context tokens a Claude Code session must exceed before a cold follow-up can clear older tool output. Smaller sessions save little from trimming.",
        ),
};
