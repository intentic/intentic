import { NOTHING_TO_OPEN_PATH, settleNothingToOpen } from "./nothingToOpen";

const outage = { path: `/platform-unavailable`, query: { returnTo: `/agents` } };
it.each([
    [`/setup`, NOTHING_TO_OPEN_PATH],
    [{ path: `/setup`, query: { sandbox: `pending` } }, NOTHING_TO_OPEN_PATH],
    [true, true],
    [`/recover`, `/recover`],
    [outage, outage],
])(`settles the shell gate's %j to %j`, (gate, landing) => {
    expect(settleNothingToOpen(gate)).toBe(landing);
});
