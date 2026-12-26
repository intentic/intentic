import type { HostedPlanMachine, HostedPlanState } from "@intentic/api-contract";
import { FREE_TIER, hostedTier } from "@intentic/constants";
import { hostedLane, hostedMachine, spentHours } from "../../../testing/hostedPlan";
import { planMove, planMoving } from "../../../models/hosted-plan/planMoves";
import { billOf, cardLead, moveSteps, newSandboxPlan, openingTier, periodLeft, planDiff, planOffer, prorationUsd } from "./planChange";
import { planLadder, rungOf } from "./planLadder";

// What a change of plan does and costs: the act each press sends, whether it spends money and how much, which press a
// sandbox's card leads with, and what the bill adds up to. The sentences around the figures are the catalog's.

const STANDARD = hostedTier(`standard`);
const MAX = hostedTier(`max`);
// Billing displays the renewal in the reader's time zone. Start on Dec 26 locally and serialize it as the API does.
const RENEWS_AT = new Date(2026, 11, 26).toISOString();
const HALFWAY = Date.parse(RENEWS_AT) - 15 * 86_400_000;

const paidHours = (tier: string) => spentHours(0, hostedTier(tier).monthlyHours * 60, `slot`);
const machine = (id: string, tier: string, extra: Partial<HostedPlanMachine> = {}): HostedPlanMachine => ({
    ...hostedMachine(id, tier === FREE_TIER.id ? spentHours(0) : paidHours(tier), tier),
    paid: tier !== FREE_TIER.id,
    ...extra,
});
const account = (machines: HostedPlanMachine[], extra: Partial<HostedPlanState> = {}, hosted: Partial<NonNullable<HostedPlanState[`hosted`]>> = {}): HostedPlanState => ({
    enabled: true,
    onPlan: true,
    status: `active`,
    renewsAt: RENEWS_AT,
    priceUsd: STANDARD.priceUsd,
    onSale: [`standard`, `max`],
    hosted: { ...hostedLane(machines), freeLeft: 1, ...hosted },
    ...extra,
});
const offer = (state: HostedPlanState, sandboxId: string, tier: string, now = HALFWAY) => {
    const ladder = planLadder(state);
    const box = state.hosted?.machines.find((row) => row.sandboxId === sandboxId);
    if (box === undefined) {
        throw new Error(`no ${sandboxId}`);
    }
    return planOffer({ state, ladder, machine: box, now }, rungOf(ladder, tier));
};

describe(`the rest of the month`, () => {
    test(`is the share of the period from now to the renewal date, the period being the calendar month before it`, () => {
        expect(periodLeft(RENEWS_AT, HALFWAY)).toBe(0.5);
        expect(periodLeft(RENEWS_AT, Date.parse(RENEWS_AT))).toBe(0);
        expect(periodLeft(RENEWS_AT, Date.parse(`2026-11-01T00:00:00.000Z`))).toBe(1);
    });

    // February has no 31st: read as one, the month before began on 3 March and an upgrade was quoted too much.
    test(`began on the last day of a month too short for the renewal's`, () => {
        expect(periodLeft(`2026-03-31T00:00:00.000Z`, Date.parse(`2026-02-28T00:00:00.000Z`))).toBe(1);
        expect(periodLeft(`2026-03-31T00:00:00.000Z`, Date.parse(`2026-03-03T00:00:00.000Z`))).toBe(28 / 31);
    });

    test(`an upgrade adds the difference in price for that share, to the cent, never less than nothing`, () => {
        expect(prorationUsd(20, 0, 0.5)).toBe(10);
        expect(prorationUsd(50, 20, 2 / 3)).toBe(20);
        expect(prorationUsd(20, 0, 0.6667)).toBe(13.33);
        expect(prorationUsd(20, 50, 0.5)).toBe(0);
    });
});

// The amounts a sentence about money names, in order.
const amounts = (price: string | undefined): readonly string[] => price?.match(/\$[\d.]*\d/gu) ?? [];
const UNPAID: Partial<HostedPlanState> = { onPlan: false, status: undefined, renewsAt: undefined };

describe(`what a press does, and what it says it costs`, () => {
    const free = [machine(`box`, `free`)];

    test(`an upgrade on a subscription charges the rest of this month, then the monthly price`, () => {
        const shown = offer(account(free), `box`, `standard`);
        expect(shown).toMatchObject({ act: `change`, tier: `standard`, paid: true, restarts: true });
        expect([amounts(shown.price), amounts(shown.label)]).toEqual([[`$10.00`, `$20`], [`$20`]]);
    });

    test(`from a paid plan, only the difference is prorated`, () => {
        expect(amounts(offer(account([machine(`api`, `standard`)]), `api`, `max`).price)).toEqual([`$15.00`, `$50`]);
    });

    test(`a first purchase is Stripe's page, at the monthly price`, () => {
        const shown = offer(account(free, UNPAID), `box`, `standard`);
        expect(shown).toMatchObject({ act: `checkout`, paid: true });
        expect(amounts(shown.price)).toEqual([`$20`]);
    });

    test(`a downgrade waits for the renewal date, charging and restarting nothing`, () => {
        const shown = offer(account([machine(`docs`, `max`)]), `docs`, `standard`);
        expect(shown).toMatchObject({ act: `change`, paid: false, restarts: false });
        expect([shown.label, shown.price].every((words) => words?.includes(`Dec 26`))).toBe(true);
        expect(amounts(shown.price)).toEqual([]);
    });

    // Every press here spends nothing: a second subscription, a plan already paid for or a retry must never be charged.
    test.each<[string, HostedPlanState, string, string]>([
        [`an upgrade waits for the card while a charge is being retried`, account(free, { onPlan: false, status: `past_due` }), `standard`, `blocked`],
        [`a plan already paid for on no sandbox is used`, account(free, {}, { openSeats: { standard: 1 } }), `standard`, `change`],
        [`a comped account moves up at once`, account(free, { comped: true, status: undefined }), `standard`, `change`],
        [`a comped account moves down at once`, account([machine(`box`, `max`)], { comped: true, status: undefined }), `standard`, `change`],
        [`a waiting downgrade is withdrawn`, account([machine(`box`, `max`, { change: { tier: `standard`, at: RENEWS_AT } })]), `max`, `keep`],
        [
            `an upgrade whose resize did not finish is tried again`,
            account([
                machine(`box`, `free`, {
                    change: { tier: `standard`, at: `2026-12-10T00:00:00.000Z` },
                    migration: { state: `rolledBack`, toTier: `standard`, startedAt: `2026-12-10T00:00:00.000Z`, error: `The new machine did not start.` },
                }),
            ]),
            `standard`,
            `retry`,
        ],
        [`the plan it is on is nothing to press`, account([machine(`box`, `standard`)]), `standard`, `current`],
    ])(`%s, with nothing more to pay`, (_case, state, tier, act) => {
        const shown = offer(state, `box`, tier);
        expect(shown).toMatchObject({ act, tier, paid: false });
        expect(amounts(shown.price)).toEqual([]);
    });

    test(`Free is refused while another sandbox holds it, naming that sandbox`, () => {
        const state = account([machine(`scratch`, `free`), machine(`api`, `standard`)], {}, { freeLeft: 0 });
        expect(offer(state, `api`, `free`)).toMatchObject({ act: `blocked`, why: expect.stringContaining(`scratch`) });
    });
});

describe(`what a change changes`, () => {
    test(`a downgrade keeps its disk, since disks never shrink`, () => {
        const state = account([machine(`docs`, `max`)]);
        const ladder = planLadder(state);
        const [box] = state.hosted?.machines ?? [];
        if (box === undefined) {
            throw new Error(`no machine`);
        }
        const disk = planDiff(box, rungOf(ladder, `max`), rungOf(ladder, `standard`)).find((row) => row.from === `${MAX.volumeGb} GB`);
        expect(disk).toMatchObject({ to: expect.stringContaining(`${MAX.volumeGb} GB`), more: false });
    });
});

describe(`what a sandbox's Plan card leads with`, () => {
    const ladder = planLadder(account([]));
    const lead = (box: HostedPlanMachine) => cardLead({ ladder, machine: box, now: HALFWAY });

    test(`a free sandbox with plenty of hours is offered a change, quietly`, () => {
        expect(lead(machine(`box`, `free`))).toEqual({ kind: `change` });
    });

    test(`a free sandbox at a fifth of its hours, out of them, or running out of memory is offered the next plan up`, () => {
        const fifth = FREE_TIER.monthlyHours * 60 * 0.8;
        expect(lead(machine(`box`, `free`, { hours: spentHours(fifth) }))).toMatchObject({ kind: `upgrade`, to: { id: `standard` } });
        expect(lead(machine(`box`, `free`, { hours: spentHours(FREE_TIER.monthlyHours * 60) }))).toMatchObject({ kind: `upgrade` });
        expect(lead(machine(`box`, `free`, { oomsThisWeek: 3 }))).toMatchObject({ kind: `upgrade`, to: { id: `standard` } });
    });

    test(`a paid sandbox is never pushed up, a lapsed one is renewed, a failed upgrade tried again, and a restart offers nothing`, () => {
        expect(lead(machine(`api`, `standard`, { oomsThisWeek: 5 }))).toEqual({ kind: `change` });
        expect(lead(machine(`api`, `standard`, { paid: false }))).toEqual({ kind: `renew` });
        const due = { tier: `standard`, at: `2026-12-10T00:00:00.000Z` };
        expect(lead(machine(`box`, `free`, { change: due, migration: { state: `failed`, toTier: `standard`, startedAt: due.at } }))).toEqual({ kind: `retry`, tier: `standard` });
        expect(lead(machine(`box`, `free`, { change: due, migration: { state: `applying`, toTier: `standard`, startedAt: due.at } }))).toEqual({ kind: `none` });
    });

    test(`the dialog opens on the plan the press is about`, () => {
        const context = (box: HostedPlanMachine) => ({ ladder, machine: box, now: HALFWAY });
        expect(openingTier(context(machine(`box`, `free`)))).toBe(`standard`);
        expect(openingTier(context(machine(`docs`, `max`, { change: { tier: `standard`, at: RENEWS_AT } })))).toBe(`max`);
    });
});

describe(`the bill`, () => {
    test(`is every paid sandbox and every plan on no sandbox, and next month's says what a scheduled change makes it`, () => {
        const state = account(
            [machine(`scratch`, `free`), machine(`api`, `standard`), machine(`docs`, `max`, { change: { tier: `standard`, at: RENEWS_AT } }), machine(`old`, `standard`, { paid: false })],
            {},
            { openSeats: { standard: 1 } },
        );
        expect(billOf(state, planLadder(state), HALFWAY)).toEqual({ monthlyUsd: 2 * STANDARD.priceUsd + MAX.priceUsd, nextUsd: 3 * STANDARD.priceUsd });
    });

    test(`ending the subscription makes next month's nothing`, () => {
        const state = account([machine(`api`, `standard`)], { cancelAtPeriodEnd: true });
        expect(billOf(state, planLadder(state), HALFWAY)).toEqual({ monthlyUsd: STANDARD.priceUsd, nextUsd: 0 });
    });
});

describe(`a plan on its way`, () => {
    const due = `2026-12-10T00:00:00.000Z`;

    test(`a change in the future is scheduled; a due upgrade restarts in steps; a due downgrade waits for its machine`, () => {
        expect(planMove(machine(`d`, `max`, { change: { tier: `standard`, at: RENEWS_AT } }), HALFWAY)).toEqual({ kind: `scheduled`, tier: `standard`, at: RENEWS_AT });
        expect(planMove(machine(`b`, `free`, { change: { tier: `standard`, at: due } }), HALFWAY)).toEqual({ kind: `moving`, tier: `standard`, since: due, step: `snapshot` });
        expect(planMove(machine(`d`, `max`, { change: { tier: `standard`, at: due } }), HALFWAY)).toEqual({ kind: `waiting`, tier: `standard` });
    });

    test(`the steps are paid, then snapshot, resize and start, each done once the machine is past it`, () => {
        const box = machine(`b`, `free`, { change: { tier: `standard`, at: due }, migration: { state: `applying`, toTier: `standard`, startedAt: due } });
        const move = planMove(box, HALFWAY);
        if (move.kind !== `moving`) {
            throw new Error(`not moving`);
        }
        expect(moveSteps(move, `free`, false).map((step) => [step.key, step.state])).toEqual([
            [`paid`, `done`],
            [`snapshot`, `done`],
            [`resizing`, `active`],
            [`starting`, `todo`],
        ]);
        expect(planMoving(account([box]), HALFWAY)).toBe(true);
        expect(planMoving(account([machine(`b`, `free`)]), HALFWAY)).toBe(false);
    });
});

describe(`a new sandbox on a plan`, () => {
    // Stripe sent the browser back before its webhook landed: the same payment must not be offered a second time.
    test.each<[string, HostedPlanState, string, boolean, { act: ReturnType<typeof newSandboxPlan>["act"]; paid: boolean; costs: string[] }]>([
        [`Free is a plain create`, account([]), `free`, false, { act: `create`, paid: false, costs: [] }],
        [`a subscriber reserves a plan first, the rest of this month prorated`, account([]), `standard`, false, { act: `reserve`, paid: true, costs: [`$10.00`, `$20`] }],
        [`a plan already paid for and waiting is used`, account([], {}, { openSeats: { max: 1 } }), `max`, false, { act: `reserve`, paid: false, costs: [] }],
        [`an account paying for nothing yet goes to Stripe's page`, account([], UNPAID), `standard`, false, { act: `checkout`, paid: true, costs: [`$20`] }],
        [`back from Stripe's page, the press waits for the plan just bought`, account([], UNPAID), `standard`, true, { act: `confirming`, paid: false, costs: [] }],
        [`once that plan landed it is used, whatever the address still says`, account([], {}, { openSeats: { standard: 1 } }), `standard`, true, { act: `reserve`, paid: false, costs: [] }],
    ])(`%s`, (_case, state, tier, confirming, expected) => {
        const { act, paid, price } = newSandboxPlan(state, rungOf(planLadder(state), tier), HALFWAY, confirming);
        expect({ act, paid, costs: amounts(price) }).toEqual(expected);
    });
});
