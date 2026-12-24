import type { LandedMessageDraft } from "@intentic/sandbox-contract/schemas/agents";
import { draftProgress, type PaceSample } from "./draftPace";

// The commit field's ring fills against how long drafts usually take. What is pinned: which past
// drafts a running one is measured against.

const sample = (startedAt: number, ms: number, model = `claude/sonnet`): PaceSample => ({ model, startedAt, ms });

test(`a running draft fills against the median of recent drafts, preferring the model being asked`, () => {
    const samples = [sample(1, 4000), sample(2, 30_000, `codex/gpt`), sample(3, 6000), sample(4, 8000)];
    const running: LandedMessageDraft = {
        startedAt: 10_000,
        steps: [{ provider: `claude`, model: `sonnet`, status: `asking`, at: 10_400 }],
    };
    // claude/sonnet's own drafts: 4s, 6s, 8s → 6s.
    expect(draftProgress(running, 13_000, samples)).toEqual({ elapsedMs: 3000, expectedMs: 6000, giveUpMs: undefined, measured: undefined });
    // Still reading the diff, no model yet: every recent draft counts (4, 30, 6, 8 → 7s).
    expect(draftProgress({ startedAt: 10_000, steps: [] }, 13_500, samples)?.expectedMs).toBe(7000);
});

test(`time spent on a model that refused is added, so the fallback starts its own stretch`, () => {
    const draft: LandedMessageDraft = {
        startedAt: 0,
        steps: [
            { provider: `codex`, model: `gpt`, status: `refused`, at: 1000, ms: 5000, reason: `quota` },
            { provider: `claude`, model: `sonnet`, status: `asking`, at: 6000 },
        ],
    };
    // Expected 4s usual + 5s detour = 9s.
    expect(draftProgress(draft, 4500, [sample(1, 4000)])?.expectedMs).toBe(9000);
});
