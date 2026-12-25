import { harmlessPageError } from "./page-check.js";

test("a deferred resize delivery is no error, with whatever the bridge added in brackets", () => {
    expect(harmlessPageError("ResizeObserver loop limit exceeded")).toBe(true);
    expect(harmlessPageError("Error: ResizeObserver loop completed with undelivered notifications. (page:3) (refused https://a.test/x(1))")).toBe(true);
    expect(harmlessPageError("ResizeObserver loop limit exceeded (page:3) and more")).toBe(false);
    expect(harmlessPageError("boom (page:3)")).toBe(false);
});

// With a repeated bracket group in the pattern this never comes back, which the runner's timeout reports.
test("a message made of brackets that never end is answered", () => {
    expect(harmlessPageError(`ResizeObserver loop limit exceeded (${") (".repeat(20_000)}`)).toBe(false);
});
