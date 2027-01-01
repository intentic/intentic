import { countedFailures } from "./countedFailures";

const KEY = `intentic.test.counted`;
afterEach(() => localStorage.clear());

it(`counts a standing failure once across a reload and a second window, and again once it is over`, () => {
    const page = countedFailures(KEY);
    const window = countedFailures(KEY);
    expect([page.first(`a1`, `broken`), page.first(`a1`, `broken`), window.first(`a1`, `broken`)]).toEqual([true, false, false]);
    const reloaded = countedFailures(KEY);
    expect([reloaded.first(`a1`, `broken`), reloaded.first(`a1`, `refused`), reloaded.first(`a2`, `broken`)]).toEqual([false, true, true]);
    // A page that never saw the failure, only the card past it, still lets the same one count again.
    countedFailures(KEY).over(`a1`);
    expect(countedFailures(KEY).first(`a1`, `refused`)).toBe(true);
});

it(`keeps the newest, and nothing in storage where it is the page's own`, () => {
    const page = countedFailures(KEY);
    for (let index = 0; index <= 300; index += 1) {
        page.first(`card-${index}`, `broken`);
    }
    const reloaded = countedFailures(KEY);
    expect([reloaded.first(`card-300`, `broken`), reloaded.first(`card-0`, `broken`)]).toEqual([false, true]);
    localStorage.clear();
    expect([countedFailures().first(`a1`, `broken`), localStorage.length]).toEqual([true, 0]);
});
