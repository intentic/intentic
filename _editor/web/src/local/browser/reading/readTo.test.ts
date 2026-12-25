import { placeAt, readTo } from "./readTo";

// Parts of these heights one under another in a view scrolled to `scrollTop`, whose top is at 80 on screen.
const laidOut = (scrollTop: number, heights: readonly number[]) => {
    const box = (top: number, height: number) => ({ getBoundingClientRect: () => ({ top, height, bottom: top + height }) as DOMRect });
    let from = 80 - scrollTop;
    const parts = heights.map((height) => {
        const part = box(from, height);
        from += height;
        return part;
    });
    return { parts, view: { ...box(80, 600), scrollTop } };
};

it(`is nothing at the top, and comes back to where it was`, () => {
    const top = laidOut(0, [100, 400]);
    expect(readTo(top.parts, top.view)).toBe(0);
    const { parts, view } = laidOut(276, [100, 400, 900]);
    const at = readTo(parts, view);
    expect(at).toBe(1.5);
    expect(placeAt(parts, laidOut(0, []).view, at)).toBe(0);
    expect(placeAt(laidOut(0, [100, 400, 900]).parts, laidOut(0, []).view, at)).toBe(276);
});

it(`finds the same words where a narrower window has made more lines of them`, () => {
    const narrow = laidOut(0, [200, 800, 1800]);
    expect(placeAt(narrow.parts, narrow.view, 1.5)).toBe(200 + 400 - 24);
});

it(`stays in a document that has become shorter than it was read to`, () => {
    const { parts, view } = laidOut(0, [100]);
    expect(placeAt(parts, view, 7.2)).toBe(100 - 24);
    expect(placeAt([], view, 7.2)).toBe(0);
});
