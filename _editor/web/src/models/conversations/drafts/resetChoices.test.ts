import { allowanceGroups, type GroupSpec, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import type { AccountState, AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { resetChoices } from "./resetChoices";
import { bookingOf } from "./sendLater";

// The minute after each reset ahead and the hour before that, which is what a reader books against: which resets are worth
// a row, which of them still have an hour before worth sending in, and that the time a row names is the time the message
// goes, whichever way it is booked.

const at = (day: number, hour: number, minute = 0, second = 0): number => new Date(2026, 9, day, hour, minute, second).getTime();
const NOW = at(2, 20, 19);
const seconds = (instant: number): number => Math.round(instant / 1_000);
const PLAN: GroupSpec = { id: PLAN_GROUP, gates: `all` };
const DAY = 86_400;

type Allowance = Parameters<typeof allowanceGroups>[0][number];
const reading = (...allowances: readonly Allowance[]): AccountUsage => ({ groups: allowanceGroups(allowances), measuredAt: NOW });
const session = (utilization: number, resets: number): Allowance => ({
    group: PLAN,
    periodSeconds: 5 * 3_600,
    utilization,
    resetsAt: seconds(resets),
});
const week = (utilization: number, resets: number): Allowance => ({ group: PLAN, periodSeconds: 7 * DAY, utilization, resetsAt: seconds(resets) });
const opusWeek = (utilization: number, resets: number): Allowance => ({ ...week(utilization, resets), gates: { models: [`Opus`] }, label: `Opus` });

const READY: AccountState = { kind: `ready`, room: 50 };
const rows = (
    usage: AccountUsage | undefined,
    { state = READY, model = `claude-opus-5-5`, heldUntil }: { state?: AccountState; model?: string; heldUntil?: number } = {},
) => resetChoices({ usage, state, model, heldUntil }, NOW).map(({ label, before, after }) => [label, before?.at, after.at, after.reopen === true]);

it.each<[string, AccountUsage | undefined, Parameters<typeof rows>[1], ReturnType<typeof rows>]>([
    [
        `the open five hours and the week, soonest first, a minute after each and an hour before that`,
        reading(week(29, at(5, 9)), session(50, at(2, 22, 17))),
        {},
        [
            [`5-hour session`, at(2, 21, 18), at(2, 22, 18), false],
            [`Weekly`, at(5, 8, 1), at(5, 9, 1), false],
        ],
    ],
    // A window counted from its first message turns over at any second, and rounding it up named a minute nobody would add up.
    [
        `a reset off the minute at its own second, a minute on`,
        reading(session(50, at(2, 22, 17, 20))),
        {},
        [[`5-hour session`, at(2, 21, 18, 20), at(2, 22, 18, 20), false]],
    ],
    [`only the minute after a reset due within the hour`, reading(session(50, at(2, 21, 10))), {}, [[`5-hour session`, undefined, at(2, 21, 11), false]]],
    // Claude rounds its figures, so a window reading 100% is not proven spent; there is still nothing in it worth an hour.
    [`only the minute after for a window with nothing left`, reading(session(100, at(2, 22, 17))), {}, [[`5-hour session`, undefined, at(2, 22, 18), false]]],
    // An hour before the week's reset is still inside the wait for the session's, which would refuse it.
    [
        `no hour before that falls inside the wait for a spent allowance`,
        reading(week(60, at(2, 23)), session(100, at(2, 22, 17))),
        { state: { kind: `spent`, reopensAt: seconds(at(2, 22, 17)) } },
        [
            [`5-hour session`, undefined, at(2, 22, 18), true],
            [`Weekly`, undefined, at(2, 23, 1), false],
        ],
    ],
    [`nothing for a window nobody has touched`, reading(session(0, at(2, 22, 17))), {}, []],
    [
        `nothing of another model's own week`,
        reading(week(29, at(5, 9)), opusWeek(64, at(4, 9))),
        { model: `claude-sonnet-5` },
        [[`Weekly`, at(5, 8, 1), at(5, 9, 1), false]],
    ],
    [`one row for two pools of one minute`, reading(week(29, at(5, 9)), opusWeek(64, at(5, 9))), {}, [[`Weekly`, at(5, 8, 1), at(5, 9, 1), false]]],
    // The session's own clock turns over inside a week that stays shut: a message sent then is refused.
    [
        `only the week once it is spent, as the reopen it waits for`,
        reading(week(100, at(5, 9)), session(8, at(2, 22, 17))),
        { state: { kind: `spent`, reopensAt: seconds(at(5, 9)) } },
        [[`Weekly`, undefined, at(5, 9, 1), true]],
    ],
    [`a reopen only a refusal names`, undefined, { state: { kind: `spent`, reopensAt: seconds(at(3, 1)) } }, [[`Allowance`, undefined, at(3, 1, 1), true]]],
    // A held turn goes at the reset its refusal named, whatever the account has read since.
    [
        `the reset a held turn waits for, on an account that reads open again`,
        reading(week(29, at(5, 9))),
        { heldUntil: at(2, 22, 17) },
        [
            [`Allowance`, undefined, at(2, 22, 18), true],
            [`Weekly`, at(5, 8, 1), at(5, 9, 1), false],
        ],
    ],
    [
        `that reset by its own name where the reading has it`,
        reading(session(100, at(2, 22, 17))),
        { heldUntil: at(2, 22, 17) },
        [[`5-hour session`, undefined, at(2, 22, 18), true]],
    ],
    [`nothing for a reset already past`, reading(session(50, at(2, 20, 17))), {}, []],
])(`offers %s`, (_what, usage, over, expected) => {
    expect(rows(usage, over)).toEqual(expected);
});

// The sandbox adds the minute to a reopen itself: added here too, the message would go two minutes after.
it(`books a reopen so that the sandbox's own minute lands on the time the row names`, () => {
    const [choice] = resetChoices({ usage: undefined, state: { kind: `spent`, reopensAt: seconds(at(3, 1)) }, model: `` }, NOW);
    expect(choice === undefined ? undefined : bookingOf(choice.after)).toEqual({ sendAt: at(3, 1), sendAtReopen: true });
    expect(bookingOf({ kind: `at`, at: at(3, 1, 1) })).toEqual({ sendAt: at(3, 1, 1) });
});
