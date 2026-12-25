import { BadPages, describePages, pagesWithin, parsePages } from "./pages.js";

test("ranges, an open range and a list are clipped to the document, merged, sorted, each page once", () => {
    expect(pagesWithin(parsePages("3"), 6)).toEqual([3]);
    expect(pagesWithin(parsePages("4-,2, 3-5"), 6)).toEqual([2, 3, 4, 5, 6]);
    expect(pagesWithin(parsePages("8-10"), 6)).toEqual([]);
    expect(describePages([1, 2, 3, 5, 7, 8])).toBe("1-3, 5, 7-8");
});

test.each(["0", "5-2", "first", "1,,2", ""])("--pages %p is refused", (raw) => {
    expect(() => parsePages(raw)).toThrow(BadPages);
});
