import { pageAsked, pageKept, pageLanded, pageSettled, pageStarted, pageUnseen, pageWaits } from "./pageOpen";
import { perfSpans } from "./perf";

// Time runs on the fake clock, frames included: afterFrame falls to a frame callback and a task after it.
beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

const opens = () => perfSpans().filter((span) => span.op === `page.open`);
const pass = (ms: number): void => void jest.advanceTimersByTime(ms);

// One `page.open` a section opened, as long as the person waited for it, saying whether it was the first time and whether
// its code had to be fetched: what a report of "it feels slow" is looked up by.
it(`files each page opened with the wait its reads made, once, and says a first and a cold one`, () => {
    const before = opens().length;
    pageStarted(`agents`);

    pageAsked(`capabilities`, true);
    pageWaits(true);
    pageLanded();
    pass(700);
    expect(opens()).toHaveLength(before);
    pageWaits(false);
    pass(50);
    const slow = opens().at(-1);
    expect(slow?.fields).toEqual({ page: `capabilities`, first: true, cold: true });
    expect(slow?.ms).toBeGreaterThanOrEqual(700);

    // A read begun later on the same page is no opening.
    pageWaits(true);
    pageWaits(false);
    pass(50);
    expect(opens()).toHaveLength(before + 1);

    // The page the window opened on has been opened; a page kept as only its address changes says nothing of itself.
    pageAsked(`agents`, false);
    pageLanded();
    pass(50);
    expect(opens().at(-1)?.fields).toEqual({ page: `agents`, first: false, cold: false });
});

it(`files a page left before it had answered as left`, () => {
    pageAsked(`ext/inbox`, false);
    pageWaits(true);
    pageLanded();
    pass(300);
    pageAsked(`messages`, false);
    expect(opens().at(-1)?.fields).toMatchObject({ page: `ext/inbox`, left: true });
    pageWaits(false);
    pass(50);
});

it(`times an address that sends on to another as one press, and forgets one a guard kept from happening`, () => {
    const before = opens().length;
    pageAsked(`chat`, false);
    pass(30);
    pageAsked(`agents`, false);
    pageLanded();
    pass(50);
    expect(opens()).toHaveLength(before + 1);
    expect(opens().at(-1)?.fields[`page`]).toBe(`agents`);
    expect(opens().at(-1)?.ms).toBeGreaterThanOrEqual(30);

    pageAsked(`devices`, false);
    // The one it overtook says it did not happen only after this one was asked for.
    pageKept(`agents`);
    pageKept(`devices`);
    pageLanded();
    pass(50);
    expect(opens()).toHaveLength(before + 1);
});

// A page left waiting in a window put away was as long as the window stayed away.
it(`times no page once its window is out of sight, and holds no background work for it`, async () => {
    const before = opens().length;
    let gone = false;
    pageAsked(`messages`, false);
    pageWaits(true);
    pageLanded();
    void pageSettled().then(() => (gone = true));
    pageUnseen();
    await Promise.resolve();
    expect(gone).toBe(true);
    pageWaits(false);
    pass(60_000);
    expect(opens()).toHaveLength(before);
});

// The idle walk of the app's code took the gap a pressed page spends waiting for its data.
it(`holds background work until the page being opened has settled, though not for one that never does`, async () => {
    const gone: string[] = [];
    await pageSettled();
    pageAsked(`capabilities`, false);
    pageWaits(true);
    pageLanded();
    void pageSettled().then(() => gone.push(`first`));
    pass(1_000);
    await Promise.resolve();
    expect(gone).toEqual([]);
    pageWaits(false);
    pass(50);
    await Promise.resolve();
    expect(gone).toEqual([`first`]);

    pageAsked(`ext/inbox`, false);
    pageWaits(true);
    pageLanded();
    void pageSettled().then(() => gone.push(`second`));
    pass(5_000);
    await Promise.resolve();
    expect(gone).toEqual([`first`, `second`]);
    pageWaits(false);
    pass(50);
});
