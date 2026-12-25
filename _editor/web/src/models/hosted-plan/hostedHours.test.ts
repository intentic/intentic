import type { HostedHoursMeter, HostedPlanMachine, HostedPlanState } from "@intentic/api-contract";
import { hostedTier } from "@intentic/constants";
import { HOURS_RESET_AT, hostedLane, hostedMachine as machine, spentHours } from "../../testing/hostedPlan";
import { formatDayShort, hoursMeter, lowHoursNotice, machineHours, planBadge } from "./hostedHours";

// What an account's hours come to, whose they are, and which word the plan chip carries.

const STANDARD = hostedTier(`standard`);
const RAMP_UNTIL = `2026-09-21T12:00:00.000Z`;

// One kind of hours as the wire carries it, at a forty-hour month unless a case says otherwise.
const usage = (usedMinutes: number, allowanceMinutes: number | null = 2_400, kind: HostedHoursMeter[`kind`] = `free`): HostedHoursMeter =>
    spentHours(usedMinutes, allowanceMinutes, kind);

// The account's lane, with its free hours spent this far and the machines given.
const hosted = (usedMinutes: number, allowanceMinutes: number | null = 2_400, machines: HostedPlanMachine[] = []) =>
    hostedLane(machines, usage(usedMinutes, allowanceMinutes));

const state = (over: Partial<HostedPlanState> = {}): HostedPlanState => ({ enabled: true, onPlan: false, priceUsd: 20, ...over });

// A live subscriber, whose chip differs only by the one field each case is about.
const RENEWS_AT = `2026-10-01T00:00:00.000Z`;
const subscriber = (over: Partial<HostedPlanState> = {}): HostedPlanState => state({ onPlan: true, status: `active`, renewsAt: RENEWS_AT, ...over });

it(`meters hours held to a ceiling, never below none, and none that are held to no ceiling`, () => {
    expect(hoursMeter(undefined)).toBeUndefined();
    expect(hoursMeter(usage(500, null))).toBeUndefined();
    expect(hoursMeter(usage(1_800))).toMatchObject({ remainingMinutes: 600, fraction: 0.25 });
    expect(hoursMeter(usage(9_000))).toMatchObject({ remainingMinutes: 0, fraction: 0 });
    expect(hoursMeter(usage(0, 0))).toMatchObject({ remainingMinutes: 0, fraction: 0 });
});

describe(`the account menu's plan chip`, () => {
    it(`says nothing where nothing is sold`, () => {
        expect(planBadge(undefined)).toBeUndefined();
        expect(planBadge(state({ enabled: false }))).toBeUndefined();
    });

    it.each([
        [`unspent hours`, { hosted: hosted(0) }],
        [`spent hours`, { hosted: hosted(2_400) }],
        [`no ceiling`, { hosted: hosted(500, null) }],
        [`no machine at all`, {}],
    ])(`gives the free plan one quiet word, whatever the meter says: %s`, (_case, over) => {
        expect(planBadge(state(over))).toEqual({ label: `free`, variant: `neutral`, detail: { title: `Nothing paid` } });
    });

    it.each([
        [`renews`, subscriber(), { label: `paid`, variant: `primary`, detail: { rows: [{ label: `Renews`, value: formatDayShort(RENEWS_AT) }] } }],
        // The payment provider keeps a cancelled plan `active` until its period ends.
        [
            `is cancelled`,
            subscriber({ cancelAtPeriodEnd: true }),
            { label: `ending`, variant: `warning`, detail: { rows: [{ label: `Ends`, value: formatDayShort(RENEWS_AT) }], note: `Then each sandbox moves to Free` } },
        ],
        [`is a trial`, subscriber({ status: `trialing` }), { label: `trial`, variant: `info`, detail: { rows: [{ label: `Ends`, value: formatDayShort(RENEWS_AT) }] } }],
        [`is given`, state({ onPlan: true, comped: true }), { label: `complimentary`, variant: `info`, detail: { note: `No card, no renewal` } }],
        [`has no date`, state({ onPlan: true }), { label: `paid`, variant: `primary` }],
        ...[`past_due`, `unpaid`, `incomplete`].map(
            (status) => [`has a card that fails (${status})`, state({ status, hosted: hosted(0) }), { label: `payment failed`, variant: `danger` }] as const,
        ),
    ] as const)(`says where a plan stands that %s`, (_case, plan, badge) => {
        expect(planBadge(plan)).toMatchObject(badge);
    });
});

// A slot's own month under its rung's name, the account's free hours, or a comp's hours counted against nothing.
it.each([
    [`a slot's own month`, [machine(`s1`, usage(180, STANDARD.monthlyHours * 60, `slot`), STANDARD.id)], {}, `Standard hours`, `217h of 220h left this month`],
    [`a slot's month, spent`, [machine(`s1`, usage(9_000, 9_000, `slot`), STANDARD.id)], {}, `Standard hours`, `This month's hours used up`],
    [`the free hours`, [machine(`s1`, usage(1_680))], {}, `Free hours`, `12h of 40h left this month`],
    [`the free hours, spent`, [machine(`s1`, usage(9_000))], {}, `Free hours`, `Free hours used up this month`],
    [`the free hours two machines spend`, [machine(`s1`, usage(600)), machine(`s2`, usage(600))], {}, `Free hours, shared`, `30h of 40h left this month`],
    [`a new account's first hours`, [machine(`s1`, { ...usage(120, 600), rampUntil: RAMP_UNTIL })], {}, `Free hours`, `8h of 10h left until ${formatDayShort(RAMP_UNTIL)}`],
    [`hours on the house`, [machine(`s1`, usage(95, null))], { onPlan: true, comped: true }, `On the house`, `1h 35m awake this month`],
    [`hours nobody counts`, [machine(`s1`, usage(95, null))], {}, `No hour limit`, `1h 35m awake this month`],
])(`says whose hours a machine spends and what is left: %s`, (_case, machines, over, label, line) => {
    expect(machineHours(state({ ...over, hosted: hosted(0, 2_400, machines) }), machines[0]!)).toMatchObject({ label, line });
});

describe(`the chat strip's warning`, () => {
    const notice = (hours: HostedHoursMeter) => lowHoursNotice(state({ hosted: hosted(2_300, 2_400, [machine(`s1`, hours)]) }), `s1`);

    it(`names what is left and the day the hours come back`, () => {
        expect(notice(usage(2_160))).toBe(
            `Free hours · 4h of 40h left this month. A sleeping machine spends none, and they come back on ${formatDayShort(HOURS_RESET_AT)}.`,
        );
    });

    it.each([
        [`five hours left`, usage(2_100), true],
        [`more than that`, usage(2_099), false],
        [`none left, which the machine's own page says`, usage(2_400), false],
        // An 8-hour ceiling is low by its eighth: with one hour left, not with four.
        [`the last eighth of a short allowance`, usage(420, 480), true],
        [`half of a short allowance`, usage(240, 480), false],
        // The free hours beside it are nearly spent; its own month is not.
        [`most of a slot's own month left`, usage(600, STANDARD.monthlyHours * 60, `slot`), false],
    ])(`comes only in a machine's last stretch: %s`, (_case, hours, warned) => {
        expect(notice(hours) !== undefined).toBe(warned);
    });
});
