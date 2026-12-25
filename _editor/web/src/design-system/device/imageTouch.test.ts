import { restingScale, throwFrom } from "../../../../ui/src/components/primitives/imageTouch";

const phone = { w: 384, h: 780 };

it(`rests a picture whole, never past its own size, and a screenshot of a page at the width it is read at`, () => {
    expect(restingScale({ w: 1536, h: 2048 }, phone)).toBe(0.25);
    expect(restingScale({ w: 64, h: 64 }, phone)).toBe(1);
    expect(restingScale({ w: 768, h: 9000 }, phone)).toBe(0.5);
    // A pane the page fits by less is still shown the whole of it.
    expect(restingScale({ w: 768, h: 2400 }, phone)).toBe(780 / 2400);
});

it(`carries a flick on the way the finger left it, slowing to a stop`, () => {
    const thrown = throwFrom(
        [
            { x: 300, y: 400, at: 0 },
            { x: 250, y: 400, at: 60 },
            { x: 200, y: 400, at: 100 },
        ],
        100,
    );
    const at = (elapsed: number): number => Math.round(thrown!(elapsed).x);
    expect([at(0) + 0, thrown!(0).done, thrown!(5000).done]).toEqual([0, false, true]);
    expect(at(100)).toBeLessThan(0);
    expect(at(400) - at(300)).toBeGreaterThan(at(100) - at(0));
    expect(thrown!(300).y).toBe(0);
});

it(`throws nothing when the finger stopped before it left, or barely moved`, () => {
    expect(
        throwFrom(
            [
                { x: 0, y: 0, at: 0 },
                { x: 200, y: 0, at: 40 },
            ],
            400,
        ),
    ).toBeUndefined();
    expect(
        throwFrom(
            [
                { x: 0, y: 0, at: 0 },
                { x: 2, y: 0, at: 40 },
            ],
            40,
        ),
    ).toBeUndefined();
    expect(throwFrom([], 0)).toBeUndefined();
});
