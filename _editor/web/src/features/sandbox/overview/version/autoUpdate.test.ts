// What an update that takes itself says on the card and in the lane, and which of the owner's answers apply. Instants
// are built on the runner's own calendar, since "04:00 tomorrow" is read off the reader's clock.
import type { AutoUpdate } from "@intentic/sandbox-contract/schemas/updates";
import { autoUpdateNotice, autoUpdateStatus, countdownClock, notTodayUntil } from "./autoUpdate";

const NOW = new Date(2026, 9, 4, 16, 30).getTime();
const ME = [`Ada Lovelace`, `ada@example.com`];

const waiting = (over: Partial<AutoUpdate> = {}): AutoUpdate => ({ enabled: true, phase: `waiting`, version: `1.5.0`, holds: [], ...over });

describe(`where it stands, beside the update button`, () => {
    // (2026-12-19) Secure keeps asking: guardrails that ask before a restart make every update the owner's press.
    it(`guardrails that ask before a restart make every update wait for the owner, and offer no pause`, () => {
        const status = autoUpdateStatus({ auto: waiting({ holds: [{ kind: `guardrails` }, { kind: `agents`, names: [`LEDGERLY`] }] }), downloading: false, me: ME, now: NOW });
        expect(status).toMatchObject({ tone: `consent`, icon: `shield`, title: `This update waits for you`, answer: undefined, lines: [] });
        expect(status?.detail).toContain(`Your guardrails ask before the sandbox restarts`);
    });
});

describe(`what it does to what runs here`, () => {
    const said = (auto: AutoUpdate): string | undefined => autoUpdateStatus({ auto, downloading: false, me: ME, now: NOW })?.detail;

    it(`a switch says that only the daemon restarts, waiting, counting and under way`, () => {
        const phases: Partial<AutoUpdate>[] = [{}, { phase: `countdown`, startsAt: NOW + 9_000 }, { phase: `updating` }];
        for (const over of phases) {
            expect(said(waiting({ ...over, way: `switch` }))).toMatch(/terminals, dev servers and containers keep running/i);
            expect(said(waiting({ ...over, way: `replace` }))).not.toMatch(/keep running/);
            expect(said(waiting(over))).toBe(said(waiting({ ...over, way: `replace` })));
        }
        expect(autoUpdateNotice(waiting({ phase: `countdown`, startsAt: NOW + 9_000, way: `switch` }), NOW)?.detail).toContain(`1.5.0`);
    });

    it(`the restart that brings what earlier updates left names no version`, () => {
        const due = waiting({ way: `restart`, waits: { what: `the tools`, dueAt: NOW - 1 } });
        expect(autoUpdateStatus({ auto: due, downloading: false, me: ME, now: NOW })?.title).toContain(`at the next quiet moment`);
        expect(autoUpdateNotice({ ...due, phase: `countdown`, startsAt: NOW + 9_000 }, NOW)).toMatchObject({ title: `Restarting in 0:09` });
        expect(autoUpdateNotice({ ...due, phase: `updating` }, NOW)).toMatchObject({ title: `Restarting this sandbox` });
    });

    it(`up to date, what waits for a restart is one line, and only while updates take themselves`, () => {
        const idle: AutoUpdate = { enabled: true, phase: `idle`, holds: [], waits: { what: `the tools`, dueAt: NOW + 3 * 24 * 60 * 60_000 } };
        expect(autoUpdateStatus({ auto: idle, downloading: false, me: ME, now: NOW })).toMatchObject({ detail: undefined, lines: [], answer: undefined });
        expect(autoUpdateStatus({ auto: { ...idle, enabled: false }, downloading: false, me: ME, now: NOW })).toBeUndefined();
    });
});

describe(`the lane's card`, () => {
    it(`speaks only for a countdown or the restart itself`, () => {
        expect(autoUpdateNotice(waiting(), NOW)).toBeUndefined();
        expect(autoUpdateNotice(waiting({ phase: `countdown`, startsAt: NOW + 9_000 }), NOW)).toMatchObject({ title: `Restarting to update in 0:09`, counting: true });
        expect(autoUpdateNotice(waiting({ phase: `updating` }), NOW)).toMatchObject({ title: `Updating to 1.5.0`, spin: true, counting: false });
        expect(autoUpdateNotice(waiting({ phase: `countdown`, startsAt: NOW + 9_000, enabled: false }), NOW)).toBeUndefined();
    });
});

describe(`the clocks`, () => {
    it(`counts down in minutes and seconds, never below zero`, () => {
        expect(countdownClock(NOW + 90_000, NOW)).toBe(`1:30`);
        expect(countdownClock(NOW + 6_500, NOW)).toBe(`0:07`);
        expect(countdownClock(NOW - 5_000, NOW)).toBe(`0:00`);
    });

    it(`"not today" is the next 04:00 at least four hours off: tonight in the evening, the night after past midnight`, () => {
        expect(notTodayUntil(NOW)).toBe(new Date(2026, 9, 5, 4, 0).getTime());
        expect(notTodayUntil(new Date(2026, 9, 5, 1, 0).getTime())).toBe(new Date(2026, 9, 6, 4, 0).getTime());
    });
});
