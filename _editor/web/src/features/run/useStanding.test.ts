import "@intentic/testing/dom";
import { nextTick, ref } from "vue";
import { inSetup } from "../../testing/inSetup";
import { useStanding } from "./useStanding";

// The Apps page moved down three times on a first opening, as the docks, the ports and the index came in one by one.

const standingOver = (rows: boolean, whole: boolean) => {
    const read = ref(rows);
    const settled = ref(whole);
    const { result, stop } = inSetup(() => useStanding(read, settled));
    return { read, settled, standing: result, stop };
};

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

it(`draws at once what is kept from the visit before`, () => {
    expect(standingOver(true, true).standing.value).toBe(true);
});

it(`waits for what stands over the rows, and never takes the page back`, async () => {
    const { read, settled, standing } = standingOver(false, false);
    read.value = true;
    await nextTick();
    expect(standing.value).toBe(false);
    settled.value = true;
    await nextTick();
    expect(standing.value).toBe(true);
    settled.value = false;
    read.value = false;
    await nextTick();
    expect(standing.value).toBe(true);
});

it(`draws the rows a second after they are read, whoever is still out`, async () => {
    const { read, standing } = standingOver(false, false);
    jest.advanceTimersByTime(5_000);
    expect(standing.value).toBe(false);
    read.value = true;
    await nextTick();
    jest.advanceTimersByTime(999);
    expect(standing.value).toBe(false);
    jest.advanceTimersByTime(1);
    expect(standing.value).toBe(true);
});
