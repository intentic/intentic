import { reachLine } from "./reachLine";

// Work a turn put somewhere its land will not carry, in the board's words.
const at = 1_700_000_000_000;

it(`leads with the worst of several, counts the rest, and lists every one with its files in the hover`, () => {
    const line = reachLine({
        at,
        live: [{ path: `/ext/x`, extension: `intentic.x` }, { path: `/mnt/a.ts` }],
        liveMore: 1,
        stranded: [{ dir: `fork`, uncommitted: 1, unpushed: 0 }],
        published: [{ command: `git push` }],
        publishedMore: 2,
    });
    const installed = `Changed the installed copy of intentic.x: live now, not reviewed, lost on its next update`;
    expect(line).toMatchObject({ text: `${installed} (+4 more)`, tone: `warning` });
    expect(line?.detail.split(`\n`)).toEqual([
        installed,
        `Wrote 2 files outside its branch: live now, not reviewed`,
        `  /mnt/a.ts`,
        `1 uncommitted change in fork, a clone of its own: it won't be applied`,
        `Pushed to its upstream`,
        `2 more pushes`,
    ]);
});

it(`warns of a clone's work that will not land, and only states a push`, () => {
    expect(reachLine({ at, stranded: [{ dir: `fork`, uncommitted: 2, unpushed: 4 }] })).toMatchObject({
        text: `2 uncommitted changes and 4 commits not pushed in fork, a clone of its own: they won't be applied`,
        tone: `warning`,
    });
    expect(reachLine({ at, published: [{ dir: `widgets`, remote: `origin`, branch: `main`, command: `git push origin main` }] })).toMatchObject({
        text: `Pushed to origin/main from widgets`,
        tone: `neutral`,
    });
    expect(reachLine({ at })).toBeUndefined();
});
