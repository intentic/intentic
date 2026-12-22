import type { SandboxAvailability } from "../../features/sandbox/overview/availability";
import { NO_ITEMS, NO_NEWS, newsBetween, newsItemsBetween, type TabFrame, tabMark, tabOffline, tabTitle } from "./tabSignal";

const facts = { asks: 0, offline: false, doneAway: false, working: false };

describe(`the tab's one mark`, () => {
    it(`is none when nothing is going on`, () => {
        expect(tabMark(facts)).toBeUndefined();
    });

    it(`leads with what needs the reader, whatever else holds`, () => {
        expect(tabMark({ asks: 2, offline: true, doneAway: true, working: true })).toEqual({ kind: `asks`, count: 2 });
    });

    // Its minutes are counted, so the tab says what it is rather than which page is open.
    it(`leads with an alert in its own words, over everything, the count still what needs the reader`, () => {
        expect(tabMark({ ...facts, asks: 2, offline: true, alert: `theo posted on X` })).toEqual({ kind: `asks`, count: 2, says: `theo posted on X` });
        expect(tabMark({ ...facts, alert: `theo posted on X` })).toEqual({ kind: `asks`, count: 1, says: `theo posted on X` });
        expect(tabTitle(`Agents`, { kind: `asks`, count: 1, says: `theo posted on X` }, `Offline`)).toBe(`(1) theo posted on X`);
    });

    it(`says offline over a finish or work under way, which it can no longer vouch for`, () => {
        expect(tabMark({ ...facts, offline: true, doneAway: true, working: true })).toEqual({ kind: `offline` });
    });

    it(`says a finish over work still running`, () => {
        expect(tabMark({ ...facts, doneAway: true, working: true })).toEqual({ kind: `done` });
        expect(tabMark({ ...facts, working: true })).toEqual({ kind: `working` });
    });
});

describe(`whether the tab says offline`, () => {
    it(`says it of a sandbox that answered before and went away`, () => {
        const away: readonly SandboxAvailability[] = [`unreachable`, `detached`, `removed`, `blocked`];
        expect(away.map((availability) => tabOffline(availability, true))).toEqual([
            true,
            true,
            true,
            true,
        ]);
    });

    // /setup's tab read "Offline" twenty seconds into a first install, over a sandbox nothing had started yet (2026-10-12).
    it(`does not say it of a sandbox that has never answered, which is still being set up`, () => {
        expect(tabOffline(`detached`, false)).toBe(false);
        expect(tabOffline(`blocked`, false)).toBe(false);
        expect(tabOffline(`unreachable`, false)).toBe(false);
    });

    it(`still says a removal, which is a fact rather than a silence`, () => {
        expect(tabOffline(`removed`, false)).toBe(true);
    });

    it(`never says it over a sandbox that is up, starting or catching up`, () => {
        const here: readonly SandboxAvailability[] = [`live`, `stale`, `warming`, `starting`, `busy`];
        expect(here.map((availability) => tabOffline(availability, true))).toEqual([
            false,
            false,
            false,
            false,
            false,
        ]);
    });
});

describe(`the tab's title`, () => {
    it(`is the page and the brand with no mark, or the brand alone`, () => {
        expect(tabTitle(`Agents`, undefined, `Offline`)).toBe(`Agents / intentic`);
        expect(tabTitle(undefined, undefined, `Offline`)).toBe(`intentic`);
    });

    it(`puts the mark in front, where a narrow tab still shows it`, () => {
        expect(tabTitle(`Agents`, { kind: `asks`, count: 3 }, `Offline`)).toBe(`(3) Agents / intentic`);
        expect(tabTitle(`Agents`, { kind: `done` }, `Offline`)).toBe(`✓ Agents / intentic`);
        expect(tabTitle(`Files`, { kind: `offline` }, `Sin conexión`)).toBe(`Sin conexión · Files / intentic`);
    });

    // A title change is what a browser flags on a background tab, so work starting and ending must not make one.
    it(`does not change for work under way`, () => {
        expect(tabTitle(`Agents`, { kind: `working` }, `Offline`)).toBe(`Agents / intentic`);
    });
});

const frame = (over: Partial<TabFrame> = {}): TabFrame => ({ asks: new Map(), working: new Set(), settled: new Set(), ...over });

describe(`news between two readings`, () => {
    it(`is none on the first reading`, () => {
        expect(newsBetween(undefined, frame({ asks: new Map([[`box`, new Set([`a`])]]) }))).toEqual(NO_NEWS);
    });

    it(`is an ask when a source already read gains a caller`, () => {
        const before = frame({ asks: new Map([[`box`, new Set([`a`])]]) });
        expect(newsBetween(before, frame({ asks: new Map([[`box`, new Set([`a`, `b`])]]) }))).toEqual({ asked: true, finished: 0 });
    });

    it(`is none when callers only leave or stay`, () => {
        const before = frame({ asks: new Map([[`box`, new Set([`a`, `b`])]]) });
        expect(newsBetween(before, frame({ asks: new Map([[`box`, new Set([`a`])]]) }))).toEqual(NO_NEWS);
    });

    // A roster's first read and a sandbox switched to both bring everything waiting there at once; none of it is new.
    it(`sets a baseline for a source it has not read before`, () => {
        const before = frame({ asks: new Map([[`box`, new Set()]]) });
        const after = frame({ asks: new Map([[`box`, new Set()], [`other`, new Set([`x`, `y`])]]) });
        expect(newsBetween(before, after)).toEqual(NO_NEWS);
    });

    it(`counts the turns that went from running to Finished`, () => {
        const before = frame({ working: new Set([`box/a`, `box/b`, `box/c`]) });
        const after = frame({ working: new Set([`box/c`]), settled: new Set([`box/a`, `box/b`, `box/old`]) });
        expect(newsBetween(before, after)).toEqual({ asked: false, finished: 2 });
    });

    // Keys carry their sandbox, so a switch never reads as the new box's settled cards having just finished.
    it(`finds no finish across a switch to another sandbox`, () => {
        const before = frame({ working: new Set([`one/a`]) });
        expect(newsBetween(before, frame({ settled: new Set([`two/a`]) }))).toEqual(NO_NEWS);
    });
});

// The same news by name, for a notification per caller and per finished turn (desktopSignal.ts).
describe(`news items between two readings`, () => {
    it(`names each new caller with its source, and none of a source read for the first time`, () => {
        const before = frame({ asks: new Map([[`box`, new Set([`a`])], [`box#held`, new Set()]]) });
        const after = frame({
            asks: new Map([
                [`box`, new Set([`a`, `b`, `c`])],
                [`box#held`, new Set([`w1`])],
                [`other`, new Set([`x`])],
            ]),
        });
        expect(newsItemsBetween(before, after)).toEqual({
            asked: [
                { source: `box`, key: `b` },
                { source: `box`, key: `c` },
                { source: `box#held`, key: `w1` },
            ],
            finished: [],
        });
    });

    it(`names each turn that went from running to Finished`, () => {
        const before = frame({ working: new Set([`box/a`, `box/b`]) });
        const after = frame({ working: new Set([`box/b`]), settled: new Set([`box/a`]) });
        expect(newsItemsBetween(before, after)).toEqual({ asked: [], finished: [`box/a`] });
    });

    it(`is nothing on the first reading`, () => {
        expect(newsItemsBetween(undefined, frame({ asks: new Map([[`box`, new Set([`a`])]]) }))).toEqual(NO_ITEMS);
    });
});
