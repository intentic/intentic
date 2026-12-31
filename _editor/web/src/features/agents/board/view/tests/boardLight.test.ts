import { type Box, lightFor, lightOn } from "../../../../../skins/lightFor";

// Pins where the Sunset skin's picture is lit: in the widest gap the cards leave over its horizon, as strongly as that gap
// is open, held where it is while the board shifts a little.

const SCREEN = { width: 1600, height: 900 };
const BOARD: Box = { left: 0, top: 0, right: 1200, bottom: 900 };
const lane = (left: number, bottom: number): Box => ({ left, right: left + 580, top: 60, bottom });

describe(`the light behind the board`, () => {
    it(`stands in the lane whose cards leave the horizon open`, () => {
        const light = lightFor(BOARD, [lane(10, 890), lane(610, 400)], SCREEN)!;
        expect(light.x).toBeGreaterThan(700);
        expect(light.x).toBeLessThan(1100);
        expect(light.strength).toBeGreaterThan(0.5);
        expect(light.strength).toBeLessThan(0.9);
    });

    it(`goes out behind a full board, and is widest over an empty one`, () => {
        const full = lightFor(BOARD, [lane(10, 890), lane(610, 890)], SCREEN)!;
        const empty = lightFor(BOARD, [], SCREEN)!;
        const half = lightFor(BOARD, [lane(10, 890)], SCREEN)!;
        expect(full.strength).toBeLessThan(0.05);
        expect(empty.strength).toBe(1);
        expect(Math.abs(empty.x - 600)).toBeLessThan(30);
        expect(empty.reach).toBeGreaterThan(half.reach);
    });

    it(`stays where it is while a card comes or goes, and moves once its gap is covered`, () => {
        const right = lightFor(BOARD, [lane(10, 890), lane(610, 400)], SCREEN)!;
        const nudged = lightFor(BOARD, [lane(10, 890), lane(610, 520)], SCREEN, right)!;
        expect({ ...nudged, strength: 0 }).toEqual({ ...right, strength: 0 });
        expect(nudged.strength).toBeLessThanOrEqual(right.strength);
        expect(lightFor(BOARD, [lane(10, 400), lane(610, 890)], SCREEN, right)!.x).toBeLessThan(500);
    });

    it(`has nowhere to stand on a board that shows none of the horizon`, () => {
        expect(lightFor({ ...BOARD, bottom: 200 }, [], SCREEN)).toBeUndefined();
    });

    it(`is drawn on a picture the window sits inside, and is itself where the picture is the window`, () => {
        const light = lightFor(BOARD, [], SCREEN)!;
        expect(lightOn(light, { x: 0, y: 0 })).toBe(light);
        expect(lightOn(light, { x: 300, y: 143 })).toEqual({ ...light, x: light.x + 300, y: light.y + 143 });
    });
});
