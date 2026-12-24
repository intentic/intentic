import { movedHereWords, childNewsOf, stoppedWords, restartedWords, waitingWords } from "@intentic/sandbox-contract/events/child-news";
import { firstSentence, newsBlock } from "./newsLines";

const FAILURE =
    "Preparing the runner's workspace failed: the runner \"omen\" runs an older build (0.0.0), whose sync can lose a turn's uncommitted work, so nothing was sent there. Update it (Devices, its Update button), or move this conversation here to go on in this sandbox.";
const moved = (child: string, title: string, failure = FAILURE) => childNewsOf(movedHereWords({ child, title }, `omen`, failure))!;

describe(`newsBlock`, () => {
    // 2026-12-15: six lines of the sandbox's instructions to the agent, in the owner's own bubble, said again per restart.
    it(`says what keeps a waiting subagent from starting, by its siblings' names`, () => {
        const news = childNewsOf(
            waitingWords({ child: `sub-pony`, title: `One WebSocket for live streams` }, [`sub-canoe`, `sub-reef`], [
                { child: `sub-canoe`, stands: `failed` },
                { child: `sub-reef`, stands: `held` },
            ]),
        )!;
        const titles = new Map([[`sub-canoe`, `Faster re-probe`]]);
        expect(newsBlock([news], (id) => titles.get(id) ?? id)).toMatchObject({
            sentence: `Blocked: “Faster re-probe” failed; “sub-reef” has work held on its branch`,
            tone: `warning`,
            fix: undefined,
        });
    });

    // 2026-11-26: four subagents one cause moved here read as four screens of the owner's own words.
    it(`says one cause once over any number of subagents, with the press that fixes it`, () => {
        const said = { sentence: `Moved here from omen, which needs an update`, tone: `warning`, fix: { label: `Update omen`, runner: `omen` } };
        expect(newsBlock([moved(`sub-a`, `#8 Lighter pnpm dev`), moved(`sub-b`, `#2 Targeted reclaim`)])).toMatchObject({ heading: `2 subagents`, ...said });
        expect(newsBlock([moved(`sub-a`, `Catch web and demo up`)])).toMatchObject({ heading: undefined, ...said });
        expect(newsBlock([moved(`sub-a`, `A`, `Preparing the runner's workspace failed: no disk. Nothing ran there. To run this task anyway, run it here.`)])).toMatchObject({
            sentence: `Moved here from omen: no disk.`,
            fix: { label: `Open Devices`, runner: `omen` },
        });
    });

    it(`leaves each line its own words where they differ, in the loudest one's tone`, () => {
        const stopped = childNewsOf(stoppedWords({ child: `sub-b`, title: `B` }, `its allowance never reopened. Send it again.`))!;
        expect(newsBlock([moved(`sub-a`, `A`), stopped])).toMatchObject({ sentence: undefined, tone: `danger` });
        expect(newsBlock([stopped]).sentence).toBe(`Stopped, won't run again: its allowance never reopened.`);
        expect(newsBlock([childNewsOf(restartedWords({ child: `sub-c` }))!])).toMatchObject({ sentence: `Starting again after a restart`, fix: undefined });
    });
});

describe(`firstSentence`, () => {
    it(`never cuts a version or a file name in half`, () => {
        expect(firstSentence(`Runs 0.0.0 from app.ts now. Then more.`)).toBe(`Runs 0.0.0 from app.ts now.`);
        expect(firstSentence(`no stop at all`)).toBe(`no stop at all`);
    });
});
