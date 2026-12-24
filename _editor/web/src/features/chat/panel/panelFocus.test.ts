import { type DrawnPanel, panelsAgree, panelVerdict, repairsFor } from "./panelFocus";

// How the focus check reads the panels on the page against the focused chat (panelFocusWatch.ts): on 2026-11-23 the board
// ringed the clicked card while the docked chat drew another one. Each finding asks for its own repair.
const live = (focus: string | undefined, onScreen = true): DrawnPanel => ({ focus, live: true, onScreen });
const orphan = (focus: string, onScreen = true): DrawnPanel => ({ focus, live: false, onScreen });

it.each<[string, DrawnPanel[], boolean, ReturnType<typeof repairsFor>]>([
    [`draws the focused chat`, [live(`focused`)], true, []],
    [`draws another chat, and the focus has a tab`, [live(`other`)], true, [`remount`]],
    [`draws another chat, and the focus names one with no tab`, [live(`other`)], false, [`refocus`]],
    [`cannot be seen, whatever it last drew`, [live(`other`, false), live(undefined, false)], true, []],
    [`is owned by nobody, on screen or off`, [orphan(`other`), orphan(`focused`, false), live(`focused`)], true, [`drop-orphans`]],
    [`is stale beside one nobody owns`, [orphan(`other`), live(`other`)], true, [`drop-orphans`, `remount`]],
])(`repairs a panel that %s`, (_name, panels, hasTab, repairs) => {
    const verdict = panelVerdict(`focused`, panels);
    expect(repairsFor(verdict, hasTab)).toEqual(repairs);
    expect(panelsAgree(verdict)).toBe(repairs.length === 0);
});
