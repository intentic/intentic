import { movedHereWords, childNewsOf, stoppedWords, restartedWords, waitingWords } from "@intentic/sandbox-contract/events/child-news";
import { firstSentence, newsBlock, newsSentence } from "./newsLines";

const FAILURE =
    "Preparing the runner's workspace failed: the runner \"omen\" runs an older build (0.0.0), whose sync can lose a turn's uncommitted work, so nothing was sent there. Update it (Devices, its Update button), or move this conversation here to go on in this sandbox.";
const moved = (child: string, title: string, failure = FAILURE) => childNewsOf(movedHereWords({ child, title }, `omen`, failure))!;

describe(`newsBlock`, () => {
    // 2026-12-15: six lines of the sandbox's instructions to the agent, in the owner's own bubble, said again per restart.
    // A waiting subagent is its name over one sentence naming what blocks it, by that sibling's title.
    it(`says what keeps a waiting subagent from starting, by its siblings' names`, () => {
        const news = childNewsOf(
            waitingWords({ child: `sub-pony`, title: `One WebSocket for live streams` }, [`sub-canoe`, `sub-reef`], [
                { child: `sub-canoe`, stands: `failed` },
                { child: `sub-reef`, stands: `held` },
            ]),
        )!;
        const titles = new Map([[`sub-canoe`, `Faster re-probe`]]);
        const one = newsBlock([news], (id) => titles.get(id) ?? id);
        expect(one.sentence).toBe(`Blocked: “Faster re-probe” failed; “sub-reef” has work held on its branch`);
        expect(one.tone).toBe(`warning`);
        expect(one.icon).toBe(`pause`);
        expect(one.fix).toBeUndefined();
    });

    // 2026-11-26: four subagents one cause moved here read as four screens of the owner's own words.
    it(`heads news back to back with how many, and says what became of them and why once`, () => {
        const block = newsBlock([moved(`sub-a`, `#8 Lighter pnpm dev`), moved(`sub-b`, `#2 Targeted reclaim`), moved(`sub-c`, `#1 WSL card`)]);
        expect(block.heading).toBe(`3 subagents`);
        expect(block.sentence).toBe(`Moved here from omen, which needs an update`);
        expect(block.tone).toBe(`warning`);
        expect(block.fix).toEqual({ label: `Update omen`, runner: `omen` });
    });

    // 2026-12-02: one subagent's move drew its name, a wrapped label, the sandbox's whole sentence in amber and an
    // "Open Devices" on four ragged lines. It is its name over one sentence, and the press that fixes the runner.
    it(`heads one piece of news with nothing but its own name, and says it in one sentence`, () => {
        const one = newsBlock([moved(`sub-a`, `Catch web and demo up`)]);
        expect(one.heading).toBeUndefined();
        expect(one.sentence).toBe(`Moved here from omen, which needs an update`);
        expect(one.fix?.label).toBe(`Update omen`);
    });

    it(`says a runner's other failures as their first sentence, and opens Devices for them`, () => {
        const one = newsBlock([moved(`sub-a`, `A`, `Preparing the runner's workspace failed: no disk. Nothing ran there. To run this task anyway, run it here.`)]);
        expect(one.sentence).toBe(`Moved here from omen: no disk.`);
        expect(one.fix).toEqual({ label: `Open Devices`, runner: `omen` });
    });

    it(`leaves each line its own words, and says no sentence, where they differ`, () => {
        const block = newsBlock([moved(`sub-a`, `A`), childNewsOf(stoppedWords({ child: `sub-b`, title: `B` }, `no fallback took it.`))!]);
        expect(block.sentence).toBeUndefined();
        // The loudest line colours the mark.
        expect(block.tone).toBe(`danger`);
        expect(block.icon).toBe(`stop`);
    });

    it(`offers no press for news nothing on another page fixes`, () => {
        expect(newsBlock([childNewsOf(restartedWords({ child: `sub-c` }))!])).toMatchObject({ sentence: `Starting again after a restart`, tone: `neutral`, fix: undefined });
    });
});

describe(`newsSentence`, () => {
    it(`is what became of it, then the cause's first sentence`, () => {
        expect(newsSentence(childNewsOf(stoppedWords({ child: `sub-b`, title: `B` }, `its allowance never reopened. Send it again.`))!)).toBe(
            `Stopped, won't run again: its allowance never reopened.`,
        );
    });
});

describe(`firstSentence`, () => {
    it(`never cuts a version or a file name in half`, () => {
        expect(firstSentence(`Runs 0.0.0 from app.ts now. Then more.`)).toBe(`Runs 0.0.0 from app.ts now.`);
        expect(firstSentence(`no stop at all`)).toBe(`no stop at all`);
    });
});
