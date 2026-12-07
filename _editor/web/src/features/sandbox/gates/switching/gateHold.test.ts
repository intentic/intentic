// The connecting card a switch puts up is held back while the wait may end by itself, so a sandbox that answers within a
// moment never flashes it; a verdict is said at once, and a card already shown never blinks out mid-wait.
import { effectScope, nextTick, ref } from "vue";
import { GATE_HOLD_MS, useGateHold } from "./gateHold";

const standing = ref<string | undefined>(undefined);
const quiet = ref(true);
let scope: ReturnType<typeof effectScope>;
const hold = () => {
    scope = effectScope();
    return scope.run(() => useGateHold(() => standing.value, () => quiet.value))!;
};

beforeEach(() => {
    jest.useFakeTimers();
    standing.value = undefined;
    quiet.value = true;
});

afterEach(() => {
    scope.stop();
    jest.useRealTimers();
});

it(`holds a quiet wait's card back, then lets it show`, async () => {
    const held = hold();
    expect(held.value).toBe(false);
    standing.value = `a`;
    await nextTick();
    expect(held.value).toBe(true);
    jest.advanceTimersByTime(GATE_HOLD_MS - 1);
    expect(held.value).toBe(true);
    jest.advanceTimersByTime(1);
    expect(held.value).toBe(false);
});

it(`holds from the first frame when the page opens on a gate`, () => {
    standing.value = `a`;
    expect(hold().value).toBe(true);
});

it(`never shows a card for a connect that answers within the hold`, async () => {
    const held = hold();
    standing.value = `a`;
    await nextTick();
    jest.advanceTimersByTime(GATE_HOLD_MS / 2);
    standing.value = undefined;
    await nextTick();
    expect(held.value).toBe(false);
    // The timer the gate left behind does nothing once it lifted.
    standing.value = `b`;
    await nextTick();
    jest.advanceTimersByTime(GATE_HOLD_MS / 2);
    expect(held.value).toBe(true);
});

it(`says a verdict at once, and does not hide it again when the wait turns quiet`, async () => {
    const held = hold();
    standing.value = `a`;
    await nextTick();
    quiet.value = false;
    await nextTick();
    expect(held.value).toBe(false);
    quiet.value = true;
    await nextTick();
    expect(held.value).toBe(false);
});

it(`keeps a card that has shown up for the rest of its wait`, async () => {
    const held = hold();
    standing.value = `a`;
    await nextTick();
    jest.advanceTimersByTime(GATE_HOLD_MS);
    quiet.value = false;
    await nextTick();
    quiet.value = true;
    await nextTick();
    expect(held.value).toBe(false);
});

it(`holds again for the next sandbox switched to while the gate stands`, async () => {
    const held = hold();
    standing.value = `a`;
    await nextTick();
    jest.advanceTimersByTime(GATE_HOLD_MS);
    expect(held.value).toBe(false);
    standing.value = `b`;
    await nextTick();
    expect(held.value).toBe(true);
    jest.advanceTimersByTime(GATE_HOLD_MS);
    expect(held.value).toBe(false);
});
