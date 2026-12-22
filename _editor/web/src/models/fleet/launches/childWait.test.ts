import { waitLine, waitTip } from "./childWait";

const NOW = 1_000_000;
const HOUR = 3_600_000;

test(`an account's row says what holds the child back there: what is left, or the agents it is full with`, () => {
    expect(
        waitTip(
            {
                on: `allowance`,
                accounts: [
                    { name: `a@example.com`, leftPercent: 7, reopensAt: NOW + HOUR, running: 2 },
                    { name: `b@example.com`, leftPercent: 75, running: 2, most: 2 },
                    { name: `claude`, running: 1 },
                ],
            },
            `claude`,
            NOW,
        ),
    ).toEqual({
        title: `Starts when an account has room`,
        rows: [
            { label: `a@example.com`, value: `7% left` },
            { label: `b@example.com`, value: `2/2 running` },
            { label: `Claude Code`, value: `1 running` },
        ],
    });
});

test(`a spent allowance counts down to when it is back, and says nothing once that passed`, () => {
    expect(waitTip({ on: `allowance`, accounts: [], at: NOW + 2 * HOUR }, `codex`, NOW).rows).toEqual([{ label: `Reopens`, value: `2h` }]);
    expect(waitTip({ on: `allowance`, accounts: [], at: NOW - 1 }, `codex`, NOW).rows).toEqual([]);
});

test(`the one sibling it follows and several read apart`, () => {
    expect(waitLine({ on: `siblings`, ids: [`a`] })).toBe(`Starts after this one`);
    expect(waitLine({ on: `siblings`, ids: [`a`, `b`] })).toBe(`Starts after these`);
});
