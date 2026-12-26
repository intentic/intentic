import type { SandboxAvailability } from "../../features/sandbox/overview/availability";
import { NO_ITEMS, newsItemsBetween, type TabFrame, tabMark, tabOffline, tabTitle } from "./tabSignal";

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
        expect(tabMark({ ...facts, asks: 2, offline: true, alert: `theo posted on X` })).toEqual({
            kind: `asks`,
            count: 2,
            says: `theo posted on X`,
        });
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
        expect(away.map((availability) => tabOffline(availability, true))).toEqual([true, true, true, true]);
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
        expect(here.map((availability) => tabOffline(availability, true))).toEqual([false, false, false, false, false]);
    });
});

const frame = (over: Partial<TabFrame> = {}): TabFrame => ({ asks: new Map(), working: new Set(), settled: new Set(), landing: new Set(), ...over });

// News is told by name, a notification per caller and per finished turn (desktopSignal.ts).
describe(`news between two readings`, () => {
    it(`is nothing on the first reading, nor across a switch to another sandbox, whose keys are its own`, () => {
        const settled = frame({ settled: new Set([`two/a`]) });
        expect(newsItemsBetween(undefined, settled)).toEqual(NO_ITEMS);
        expect(newsItemsBetween(frame({ working: new Set([`one/a`]) }), settled)).toEqual(NO_ITEMS);
    });

    it(`names each new caller with its source, and none of a source read for the first time`, () => {
        const before = frame({
            asks: new Map([
                [`box`, new Set([`a`])],
                [`box#held`, new Set()],
            ]),
        });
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
});
