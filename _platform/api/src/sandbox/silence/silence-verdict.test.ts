import type { HostReport } from "@intentic/api-contract";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../durations.js";
import { COMPUTER_GOING, type Going, goingExplains, goingOf, replacesGoing } from "./going.js";
import { type Absence, isLeftOn, isOurOutage, outageIsOver, type Quiet, type SilenceFacts, type SilenceVerdict, silenceVerdict } from "./silence-verdict.js";

const NOW = new Date(`2026-12-31T14:00:00.000Z`);
const minutesAgo = (minutes: number): Date => new Date(NOW.getTime() - minutes * MINUTE_MS);
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * DAY_MS);

const going = (why: Going[`why`], minutes: number): Going => ({ at: minutesAgo(minutes), why });
const report = (over: Partial<HostReport> = {}): HostReport => ({ source: `agent`, machine: `desk`, os: `linux`, stage: `done`, outcome: `failed`, checks: [], at: minutesAgo(2).toISOString(), ...over });
const absence = (days: number, hours: number, told = false): Absence => ({ since: daysAgo(days), backAt: new Date(daysAgo(days).getTime() + hours * HOUR_MS), toldAt: told ? daysAgo(days) : null });

// A sandbox on a computer that has been left on for a month, gone for twenty minutes, and nothing says why.
const facts = (over: Partial<SilenceFacts> = {}): SilenceFacts => ({
    since: minutesAgo(20),
    clockFrom: minutesAgo(20),
    ours: false,
    wanted: true,
    asleep: false,
    hosted: false,
    going: null,
    answeredAt: null,
    report: null,
    watchedSince: daysAgo(30),
    absences: [],
    ...over,
});

describe(`a sandbox that should be up and is not`, () => {
    it.each<[string, Partial<SilenceFacts>, SilenceVerdict]>([
        [`its computer is gone too`, {}, { tell: true, computer: `gone` }],
        [`its computer answers and it does not`, { answeredAt: minutesAgo(1), report: report() }, { tell: true, computer: `answers` }],
        // Whether the computer is one that is left on does not matter once it speaks for itself.
        [`a laptop that is on, whose sandbox died`, { answeredAt: minutesAgo(1), watchedSince: daysAgo(1), absences: [absence(1, 9)] }, { tell: true, computer: `answers` }],
        [`a machine of ours that runs`, { hosted: true }, { tell: true, computer: `ours` }],
        [`an update that never came back`, { going: going(`update`, 31), since: minutesAgo(30), clockFrom: minutesAgo(30) }, { tell: true, computer: `gone`, was: `update` }],
        [`its computer gave up on it`, { answeredAt: minutesAgo(1), report: report({ stage: `fixing`, at: minutesAgo(1).toISOString() }) }, { tell: true, computer: `answers` }],
    ])(`is news: %s`, (_what, over, verdict) => {
        expect(silenceVerdict(facts(over), NOW)).toEqual(verdict);
    });
});

describe(`what nobody is told of`, () => {
    it.each<[string, Quiet, Partial<SilenceFacts>]>([
        [`an update under way`, `returning`, { going: going(`update`, 20) }],
        [`a restart under way`, `returning`, { going: going(`restart`, 20) }],
        [`a computer switched off in order`, `on-purpose`, { going: going(COMPUTER_GOING.shutdown, 20) }],
        [`a computer put to sleep`, `on-purpose`, { going: going(COMPUTER_GOING.sleep, 21) }],
        [`a computer whose agent ended right beside it`, `on-purpose`, { going: going(COMPUTER_GOING.agent, 20) }],
        [`a sandbox its owner stopped`, `on-purpose`, { going: going(`stop`, 20) }],
        [`one that slept because nobody needed it`, `on-purpose`, { going: going(`sleep`, 20) }],
        [`one asleep, on a computer or with us`, `asleep`, { asleep: true, hosted: true }],
        [`an outage of ours`, `ours`, { ours: true }],
        [`an owner who does not want to hear`, `unwanted`, { wanted: false }],
        [`one gone for four minutes`, `waiting`, { since: minutesAgo(4), clockFrom: minutesAgo(4), answeredAt: minutesAgo(1) }],
        [`a computer that restarts for its own updates`, `waiting`, { since: minutesAgo(8), clockFrom: minutesAgo(8) }],
        [`its computer is mending it`, `waiting`, { since: minutesAgo(8), clockFrom: minutesAgo(8), answeredAt: minutesAgo(1), report: report({ stage: `fixing` }) }],
        [`an edge that restarted a moment ago`, `waiting`, { clockFrom: minutesAgo(2) }],
        // A laptop that is closed every night, one that was once, and one nobody has watched for long.
        [`a laptop closed at night`, `may-be-off`, { absences: [absence(3, 9), absence(2, 9), absence(1, 9)] }],
        [`a computer that was off one weekend`, `may-be-off`, { absences: [absence(10, 60)] }],
        [`a computer named yesterday`, `may-be-off`, { watchedSince: daysAgo(1) }],
        // Told of an hour ago, back, and gone again: the second message waits half an hour, the third two.
        [`a connection that comes and goes`, `waiting`, { absences: [{ since: minutesAgo(70), backAt: minutesAgo(50), toldAt: minutesAgo(60) }], answeredAt: minutesAgo(1) }],
    ])(`%s`, (_what, why, over) => {
        expect(silenceVerdict(facts(over), NOW)).toEqual({ tell: false, why });
    });

    it(`but the agent's own end says nothing of a sandbox that went on for ten minutes`, () => {
        expect(silenceVerdict(facts({ going: going(COMPUTER_GOING.agent, 30) }), NOW)).toMatchObject({ tell: true });
    });
});

describe(`whether a computer is one that is left on`, () => {
    it.each<[boolean, string, Absence[]]>([
        [true, `never away`, []],
        [true, `away for minutes`, [absence(3, 0.1)]],
        [true, `one failure its owner was told of`, [absence(3, 5, true)]],
        [false, `two of those`, [absence(3, 5, true), absence(9, 5, true)]],
        [false, `away once without a word`, [absence(3, 5)]],
        [true, `away a month ago`, [absence(28, 5)]],
    ])(`%s: %s`, (expected, _what, absences) => {
        expect(isLeftOn({ watchedSince: daysAgo(40), absences }, NOW)).toBe(expected);
    });
});

describe(`an outage of ours`, () => {
    it.each([
        // Lost and held, by owner.
        [false, 1, 1],
        [false, 1, 40],
        [true, 2, 2],
        [true, 2, 6],
        [false, 2, 7],
        [true, 14, 40],
        [true, 10, 500],
        [false, 9, 500],
    ])(`%s: %i owners of %i`, (ours, lost, held) => {
        expect(isOurOutage(lost, held)).toBe(ours);
    });

    it(`is over once half is back, or after two hours`, () => {
        expect(outageIsOver(10, 6, minutesAgo(5), NOW)).toBe(false);
        expect(outageIsOver(10, 5, minutesAgo(5), NOW)).toBe(true);
        expect(outageIsOver(10, 10, minutesAgo(121), NOW)).toBe(true);
    });
});

describe(`the last word of what goes on purpose`, () => {
    it(`explains the silence it falls beside, before or after`, () => {
        expect(goingExplains(going(`stop`, 22), minutesAgo(20))).toBe(true);
        expect(goingExplains(going(`stop`, 60), minutesAgo(20))).toBe(false);
        // A computer that lost its network first and was stopped later, once it was back on it.
        expect(goingExplains(going(`stop`, 5), minutesAgo(20))).toBe(true);
    });

    it(`is kept over the agent's own, which says least`, () => {
        expect(replacesGoing(going(`stop`, 1), COMPUTER_GOING.agent, NOW)).toBe(false);
        expect(replacesGoing(going(`stop`, 60), COMPUTER_GOING.agent, NOW)).toBe(true);
        expect(replacesGoing(going(COMPUTER_GOING.agent, 1), `stop`, NOW)).toBe(true);
        // Intentic OS shutting down asks its sandboxes to restart, for when it is on again.
        expect(replacesGoing(going(COMPUTER_GOING.shutdown, 1), `restart`, NOW)).toBe(false);
        expect(replacesGoing(going(`restart`, 1), COMPUTER_GOING.shutdown, NOW)).toBe(true);
        expect(replacesGoing(going(COMPUTER_GOING.sleep, 60), `restart`, NOW)).toBe(true);
        expect(goingOf({ goingAt: NOW, goingWhy: `some-later-reason` })).toEqual({ at: NOW, why: `stop` });
        expect(goingOf({ goingAt: null, goingWhy: null })).toBeNull();
    });
});
