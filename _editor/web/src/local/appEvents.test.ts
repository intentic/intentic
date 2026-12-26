import "@intentic/testing/dom";
import { heldAnew, navigatedPath, openedPath, openingStage } from "./appEvents";

const other = { sandbox: false, otherAccount: true, owner: `ada@work.example` };

// The desktop app's events cross a process boundary: a detail of any other shape is nothing, never a guess.
it.each<[string, (event: Event) => unknown, unknown, unknown, unknown[]]>([
    [`openedPath`, openedPath, { path: `docs/a b.md` }, `docs/a b.md`, [{ path: `` }, { path: 7 }, { file: `docs/a.md` }, `docs/a.md`]],
    [`navigatedPath`, navigatedPath, { path: `/device` }, `/device`, [{ path: `device` }]],
    [`openingStage`, openingStage, { stage: `starting` }, `starting`, [{ stage: `opening` }]],
    [`heldAnew`, heldAnew, other, other, [{ sandbox: true }]],
])(`%s reads its own event and nothing else`, (_name, read, detail, expected, wrong) => {
    expect(read(new CustomEvent(`app`, { detail }))).toEqual(expected);
    expect([...wrong, null, undefined].map((each) => read(new CustomEvent(`app`, { detail: each })))).toEqual(
        [...wrong, null, undefined].map(() => undefined),
    );
    expect(read(new Event(`app`))).toBeUndefined();
});
