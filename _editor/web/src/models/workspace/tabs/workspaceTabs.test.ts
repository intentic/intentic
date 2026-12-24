import { closeTabs, type EditorStrip, emptyPane, moveTab, placeTab, type WorkspaceTab } from "./workspaceTabs";

const file = (path: string): WorkspaceTab => ({ kind: `file`, id: path, path });
const diff = (id: string, path: string): WorkspaceTab => ({ kind: `diff`, id, label: path, status: `modified`, path });

// a.ts, b.ts, then a diff whose id isn't its path, so forgetPaths can be shown to use file paths only.
const tabs: readonly WorkspaceTab[] = [file(`a.ts`), file(`b.ts`), diff(`diff:1:s/c.ts`, `c.ts`)];
const ids = (list: readonly WorkspaceTab[]): string[] => list.map((tab) => tab.id);
// One pane holding the three tabs above, and nothing beside it: the unsplit editor.
const single = (active: string | null, preview: string | null = null): EditorStrip => ({ main: { tabs, active, preview }, side: emptyPane() });
// The split this feature exists for: a document on the left, the diff it opened on the right.
const split = (): EditorStrip => ({
    main: {
        tabs: [
            file(`a.ts`),
            { kind: `document`, id: `doc:git`, extension: `git-history`, provider: `log`, path: ``, title: `History`, icon: `sitemap` },
        ],
        active: `doc:git`,
        preview: null,
    },
    side: { tabs: [diff(`diff:1:s/c.ts`, `c.ts`)], active: `diff:1:s/c.ts`, preview: `diff:1:s/c.ts` },
});

describe(`closeTabs`, () => {
    it(`Close to the Right drops only tabs after the index`, () => {
        const result = closeTabs(single(`diff:1:s/c.ts`), `main`, new Set([`diff:1:s/c.ts`]));
        expect(ids(result.strip.main.tabs)).toEqual([`a.ts`, `b.ts`]);
        // active was the closed one → falls back to the last remaining tab.
        expect(result.strip.main.active).toBe(`b.ts`);
    });

    it(`forgets only closed file paths, never diff tabs`, () => {
        const result = closeTabs(single(`a.ts`), `main`, new Set([`b.ts`, `diff:1:s/c.ts`]));
        expect(result.forgetPaths).toEqual([`b.ts`]);
    });

    it(`closes the split when the side pane's last tab goes, and gives the focus back`, () => {
        const result = closeTabs(split(), `side`, new Set([`diff:1:s/c.ts`]));
        expect(result.strip.side.tabs).toEqual([]);
        expect(result.focused).toBe(`main`);
        expect(ids(result.strip.main.tabs)).toEqual([`a.ts`, `doc:git`]);
    });

    it(`promotes the side pane when the main pane empties`, () => {
        const result = closeTabs(split(), `main`, new Set([`a.ts`, `doc:git`]));
        expect(ids(result.strip.main.tabs)).toEqual([`diff:1:s/c.ts`]);
        expect(result.strip.main.active).toBe(`diff:1:s/c.ts`);
        expect(result.strip.side.tabs).toEqual([]);
        expect(result.focused).toBe(`main`);
    });
});

describe(`moveTab`, () => {
    // The only tab crossing over: normalizeStrip folds a would-be-empty main pane straight back.
    it(`refuses to leave the main pane empty`, () => {
        const one: EditorStrip = { main: { tabs: [file(`a.ts`)], active: `a.ts`, preview: null }, side: emptyPane() };
        const result = moveTab(one, `a.ts`, `side`);
        expect(ids(result.strip.main.tabs)).toEqual([`a.ts`]);
        expect(result.strip.side.tabs).toEqual([]);
    });

    it(`does nothing for a tab that is already there, or gone`, () => {
        expect(moveTab(split(), `a.ts`, `main`).strip).toEqual(split());
        expect(moveTab(split(), `closed.ts`, `side`).strip).toEqual(split());
    });
});

describe(`placeTab`, () => {
    const incoming = diff(`diff:2:s/d.ts`, `d.ts`);

    it(`takes the replaced tab's place in the strip`, () => {
        expect(ids(placeTab(tabs, incoming, `b.ts`))).toEqual([`a.ts`, `diff:2:s/d.ts`, `diff:1:s/c.ts`]);
    });

    it(`appends when the tab to replace is gone (its × was clicked)`, () => {
        expect(ids(placeTab(tabs, incoming, `closed.ts`))).toEqual([`a.ts`, `b.ts`, `diff:1:s/c.ts`, `diff:2:s/d.ts`]);
    });

    it(`refreshes an already-open tab in place`, () => {
        const refreshed = diff(`diff:1:s/c.ts`, `c.ts`);
        const result = placeTab(tabs, refreshed, `a.ts`);
        expect(ids(result)).toEqual([`a.ts`, `b.ts`, `diff:1:s/c.ts`]);
        expect(result[2]).toBe(refreshed);
    });
});
