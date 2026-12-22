// Pins what the board's moon says on hover: how long agents wait on the owner, or that they always do, and since when the
// owner has been leaving.
import { WhenAwaySchema } from "@intentic/sandbox-contract/schemas/when-away";
import { formatClock } from "@intentic/ui/format";
import { awayTip } from "./boardAway";

test(`at rest it offers to leave, and says how long agents wait without it`, () => {
    expect(awayTip(WhenAwaySchema.parse({ afterMinutes: 45 }))).toEqual({
        title: `I'm leaving`,
        rows: [{ label: `Carry on when I'm away`, value: `after 45 min` }],
        note: `Agents stop waiting on you`,
    });
    expect(awayTip(WhenAwaySchema.parse({ carryOn: false })).rows).toEqual([{ label: `Carry on when I'm away`, value: `Off` }]);
});

test(`once pressed it says since when`, () => {
    const leftAt = Date.parse(`2026-12-22T21:40:00Z`);
    expect(awayTip(WhenAwaySchema.parse({ leftAt }))).toEqual({
        title: `You're leaving`,
        rows: [
            { label: `Since`, value: formatClock(leftAt) },
            { label: `Carry on when I'm away`, value: `after 30 min` },
        ],
    });
});
