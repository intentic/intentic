import { effectScope, type EffectScope } from "vue";
import { type OpeningStage, PAGE_PATIENCE_MS, useOpeningStage } from "./openingStage";

let scope: EffectScope;
let opening: OpeningStage;

beforeEach(() => {
    jest.useFakeTimers();
    scope = effectScope();
    opening = scope.run(() => useOpeningStage())!;
    opening.restart(false);
});
afterEach(() => {
    scope.stop();
    jest.useRealTimers();
});

it("keeps the empty tab the browser starts on to itself until the site has answered", () => {
    expect(opening.phase.value).toBe(`browser`);

    opening.opening();
    expect(opening.phase.value).toBe(`page`);
    opening.painted();
    expect(opening.shown.value).toBe(false);

    opening.opened();
    expect(opening.shown.value).toBe(true);
});

it("shows a site that answered before its picture arrived as soon as it does", () => {
    opening.opening();
    opening.opened();
    expect(opening.shown.value).toBe(false);

    opening.painted();
    expect(opening.shown.value).toBe(true);
});

it("shows a site that never answers as it stands, once it has been waited for", () => {
    opening.opening();
    opening.painted();
    jest.advanceTimersByTime(PAGE_PATIENCE_MS - 1);
    // Every later picture of the empty tab is the same wait, not a new one.
    opening.painted();
    expect(opening.shown.value).toBe(false);

    jest.advanceTimersByTime(1);
    expect(opening.shown.value).toBe(true);
});

it("shows the first picture from a daemon that says nothing of the page", () => {
    opening.started();
    expect(opening.phase.value).toBe(`page`);

    opening.painted();
    expect(opening.shown.value).toBe(true);
});

it("takes a dropped connection back to waiting, and owes the last one nothing", () => {
    opening.opening();
    opening.painted();
    opening.restart(true);
    expect(opening.phase.value).toBe(`reconnect`);

    opening.opening();
    jest.advanceTimersByTime(PAGE_PATIENCE_MS);
    expect(opening.shown.value).toBe(false);
    opening.painted();
    opening.opened();
    expect(opening.shown.value).toBe(true);
});
