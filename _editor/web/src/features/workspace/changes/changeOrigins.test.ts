import type { GitChange, RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { LandedMessageDraft } from "@intentic/sandbox-contract/schemas/agents";
import { chipMessageNotice, commitMessageOf, draftReport, landedMessage, originsOf, summarizeOrigins } from "./changeOrigins";

const change = (path: string, status: GitChange[`status`] = `modified`): GitChange => ({ path, status });
const repo = (name: string, sides: Partial<Pick<RepoChanges, `conflicted` | `staged` | `unstaged` | `origins`>>): RepoChanges => ({
    repo: name,
    conflicted: [],
    staged: [],
    unstaged: [],
    ...sides,
});

describe(`summarizeOrigins`, () => {
    test(`counts files per agent and files nobody landed as yours`, () => {
        const repos = [
            repo(`root`, {
                unstaged: [change(`a.ts`), change(`b.ts`), change(`mine.ts`)],
                origins: { "a.ts": [`agent-1`], "b.ts": [`agent-1`] },
            }),
            repo(`intentic`, { unstaged: [change(`c.ts`)], origins: { "c.ts": [`agent-2`] } }),
        ];
        expect(summarizeOrigins(repos)).toEqual({
            agents: [
                { id: `agent-1`, files: 2 },
                { id: `agent-2`, files: 1 },
            ],
            yours: 1,
        });
    });

    test(`a half-staged file is one file, not two rows`, () => {
        const repos = [repo(`root`, { staged: [change(`a.ts`)], unstaged: [change(`a.ts`)], origins: { "a.ts": [`agent-1`] } })];
        expect(summarizeOrigins(repos)).toEqual({ agents: [{ id: `agent-1`, files: 1 }], yours: 0 });
    });

    // The daemon's origin scope claims a rename through either leg; counting by the new path alone made the legend call
    // it the owner's while the agent's discard took it.
    test(`a file renamed out of an agent's landing counts for that agent, not for you`, () => {
        const repos = [repo(`root`, { staged: [{ path: `helpers.ts`, from: `util.ts`, status: `renamed` }], origins: { "util.ts": [`agent-1`] } })];
        expect(summarizeOrigins(repos)).toEqual({ agents: [{ id: `agent-1`, files: 1 }], yours: 0 });
        expect(originsOf(repos[0]!, repos[0]!.staged[0]!)).toEqual([`agent-1`]);
    });

    test(`a file two agents landed counts for both`, () => {
        const repos = [repo(`root`, { unstaged: [change(`a.ts`)], origins: { "a.ts": [`agent-2`, `agent-1`] } })];
        expect(summarizeOrigins(repos)).toEqual({
            agents: [
                { id: `agent-1`, files: 1 },
                { id: `agent-2`, files: 1 },
            ],
            yours: 0,
        });
    });

    test(`a repo the daemon reported no origins for is entirely yours`, () => {
        expect(summarizeOrigins([repo(`root`, { unstaged: [change(`a.ts`), change(`b.ts`)] })])).toEqual({ agents: [], yours: 2 });
    });
});

it(`reads an agent's sentence off its live card alone, and off the review only once it is off the roster`, () => {
    const message = { subject: `fix: cascading markers` };
    expect(landedMessage({ landedMessage: message }, undefined)).toEqual(message);
    expect(landedMessage(undefined, { landedMessage: message })).toEqual(message);
    // The review keeps the sentence of the land before until it is refreshed; reading it for a card a newer land cleared
    // headed the new land's commit with the old land's subject.
    expect(landedMessage({}, { landedMessage: message })).toBeUndefined();
    expect(landedMessage(undefined, undefined)).toBeUndefined();
});

// git reads only the message's final block as trailers, so both notes must share one paragraph.
it(`writes a landing's notes as one trailer block under the subject`, () => {
    expect(commitMessageOf({ subject: `feat: rework tabs`, note: `Tabs remember their scroll.`, breaking: `The old tab API is gone.` })).toBe(
        `feat: rework tabs\n\nRelease-Note: Tabs remember their scroll.\nBreaking-Note: The old tab API is gone.`,
    );
    expect(commitMessageOf({ subject: `feat: rework tabs` })).toBe(`feat: rework tabs`);
});

// Every way the click can return with nothing filed: the box's owner first, then a wait, then the absence.
it(`tells a box that did not fill apart: the reader's own text, a message on its way, or none coming`, () => {
    const state = { label: `Audit`, yours: false, message: undefined, draft: undefined, boxIsYours: false };
    const draft: LandedMessageDraft = { startedAt: 0, steps: [{ provider: `gemini`, model: `gemini-3-flash`, status: `asking`, at: 2_000 }] };
    const absent = chipMessageNotice(state);
    const waiting = chipMessageNotice({ ...state, draft });
    const kept = chipMessageNotice({ ...state, message: `fix: it`, boxIsYours: true });
    expect(new Set([absent, waiting, kept, undefined]).size).toBe(4);

    expect(chipMessageNotice({ ...state, label: undefined })).toBeUndefined();
    expect(chipMessageNotice({ ...state, message: `fix: it` })).toBeUndefined();
    expect(chipMessageNotice({ ...state, draft, boxIsYours: true })).toBe(kept);
    expect(chipMessageNotice({ ...state, boxIsYours: true })).toBe(absent);
    expect(chipMessageNotice({ ...state, draft: { startedAt: 0, steps: [], outcome: `failed`, finishedAt: 9_000 } })).toBe(absent);
    // Written, but not in the review yet: still the wait, never a flash of "none written".
    const answered = { provider: `gemini`, model: `gemini-3-flash`, status: `answered` as const, at: 2_000, ms: 1_000 };
    expect(chipMessageNotice({ ...state, draft: { startedAt: 0, steps: [answered], outcome: `written`, finishedAt: 3_000 } })).toBe(waiting);
});

describe(`draftReport`, () => {
    const refused = { provider: `codex`, model: `gpt-5.6`, status: `refused` as const, at: 1_000, ms: 58_000 };

    it(`tells the whole walk, each step with its time and the first clause of its reason`, () => {
        const rows = draftReport(
            {
                startedAt: 0,
                steps: [
                    { provider: `gemini`, model: `gemini-3-flash`, status: `skipped`, reason: `usage limit reached` },
                    { ...refused, reason: `Usage limit reached — the allowance is exhausted. Try again once it resets.` },
                    { ...refused, reason: `No capacity right now. Try again shortly.` },
                    { provider: `claude`, model: `claude-haiku`, status: `asking`, at: 59_000 },
                ],
            },
            121_000,
        );
        expect(rows.map((row) => [row.status, row.elapsed])).toEqual([[`skipped`, undefined], [`refused`, `58s`], [`refused`, `58s`], [`asking`, `1m 2s`]]);
        expect(rows.slice(0, 3).map((row) => row.detail)).toEqual([`usage limit reached`, `Usage limit reached`, `No capacity right now`]);
    });

    it(`closes with the draft's own reason only where no step gave it`, () => {
        const failed = { startedAt: 0, outcome: `failed` as const, reason: `usage limit reached`, finishedAt: 4_000 };
        expect(draftReport({ ...failed, steps: [] }, 0).map((row) => row.status)).toEqual([`failed`]);
        expect(draftReport({ ...failed, steps: [{ ...refused, reason: `usage limit reached` }] }, 0).map((row) => row.status)).toEqual([`refused`]);
    });
});
