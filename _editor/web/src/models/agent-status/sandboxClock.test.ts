import { clockOffset, observeRoster, resetSandboxClock, SAMPLE_TTL_MS, sandboxNow } from "./sandboxClock";

// The sandbox's clock read off the roster: a browser clock 96 s fast drew a turn one second old as "1m 36s".
const NOW = 1_700_000_000_000;
const entry = (id: string, updatedAt: number) => ({ id, updatedAt });
// One card restamped by the sandbox in a frame landing at `now`, by a clock `offset` behind this browser's.
const restamped = (offset: number, now = NOW) => observeRoster([entry(`a`, 0)], [entry(`a`, now - offset)], now);

beforeEach(() => {
    resetSandboxClock();
});

it.each([
    [`a fast browser clock, by the least delayed reading`, [96_400, 96_050, 97_900], 96_050],
    [`a slow one the other way`, [-45_000, -44_000], -45_000],
    [`no clock for delivery delay alone`, [1_999, 2_500], 0],
])(`corrects %s`, (_name, offsets, offset) => {
    for (const reading of offsets) {
        restamped(reading);
    }
    expect(clockOffset.value).toBe(offset);
    expect(sandboxNow(NOW)).toBe(NOW - offset);
});

it(`reads nothing from a card it had not seen, nor from an instant that did not move forward`, () => {
    observeRoster([entry(`a`, NOW - 90_000)], [entry(`a`, NOW - 90_000), entry(`b`, NOW - 600_000)], NOW);
    observeRoster([entry(`a`, NOW - 90_000)], [entry(`a`, NOW - 95_000)], NOW);
    expect(clockOffset.value).toBe(0);
});

it(`follows a clock the machine corrected, once the old readings age out`, () => {
    restamped(-96_000);
    restamped(300, NOW + SAMPLE_TTL_MS + 1);
    expect(clockOffset.value).toBe(0);
});
