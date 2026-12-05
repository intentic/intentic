import type { HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";

/* WHAT A LOOP SENDS BEFORE THE FIRST WORD (2026-12-05).

   A turn's opening request carries its loop's own instructions, one definition per tool it can call, the sandbox's
   composed instructions and the reminders the loop adds, all before the person's words and the notes put in front of
   them. That fixed cost decides whether a model's window can hold a turn at all (context-budget.ts contextShortfall)
   and when a turn starts shedding what a card may drop (context-trim.ts turnTrim).

   Every number below was measured, not guessed: the real CLI each loop runs at the image's pin, driven through the
   daemon's own planner and adapter against a scripted endpoint (e2e/opening-request-wire.e2e.test.ts), on a fresh
   sandbox's mounts, the first request's system text, tool definitions and loop reminders counted with the o200k
   estimate (@intentic/base estimateTokens, within 4% of the tokenizer on held-out text). The servers a published image
   adds from outside programs (the credential-free browser, the desktop, the network and pipelines extensions) cannot
   run in that suite; they are added at what this daemon's tool-schema ledger measured them at, wherever the profile
   mounts them and the loop has no tool search to defer them behind. Then 5%, rounded up to the hundred.

   docs/ops/provider-conformance.md holds the measured table. A loop or a mount that grows past a floor fails
   opening-request-budget.test.ts (the sandbox's share) or the wire suite (the loop's), and the floor is measured again.
   A runtime absent here never carries a declared window (no endpoint runs on it) or has no driver yet (Muse): it gates
   nothing, and the trim falls back to the window rungs. */

type Floors = { readonly [Profile in HarnessProfile]: number };

const HARNESS_FLOORS = new Map<AgentCapabilities["runtime"], Floors>([
    ["claude-code", { strong: 15_400, standard: 35_300, lean: 5_300 }],
    ["opencode", { strong: 32_900, standard: 32_200, lean: 4_700 }],
    ["pi", { strong: 25_900, standard: 25_200, lean: 2_300 }],
    ["codex", { strong: 31_000, standard: 31_200, lean: 5_600 }],
]);

/** A loop's fixed cost on a profile, in tokens, before the turn's own words; undefined where unmeasured. */
export const harnessFloor = (runtime: AgentCapabilities["runtime"], profile: HarnessProfile | undefined): number | undefined =>
    HARNESS_FLOORS.get(runtime)?.[profile ?? "strong"];

/** Room reserved for the reply; a truncated answer just spends the whole window again on retry. */
export const OUTPUT_RESERVE_TOKENS = 2_000;
