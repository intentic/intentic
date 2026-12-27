import { type Box, fillsTile, layoutTiles, linesDrawn, type Room, type Tile } from "./tileLayout";

const WINDOW: Room = { width: 1280, height: 640 };
const PHONE: Room = { width: 390, height: 640 };
const others = (count: number): Tile[] => Array.from({ length: count }, (_, index) => ({ key: `p${index}`, own: false }));
const me: Tile = { key: `me`, own: true };
const inside = (box: Box, room: Room): boolean => box.left >= -0.5 && box.top >= -0.5 && box.left + box.width <= room.width + 0.5 && box.top + box.height <= room.height + 0.5;
const overlap = (a: Box, b: Box): boolean => a.left < b.left + b.width - 0.5 && b.left < a.left + a.width - 0.5 && a.top < b.top + b.height - 0.5 && b.top < a.top + a.height - 0.5;

describe(`where the pictures of a call stand`, () => {
    it(`gives the one other person the whole stage, and floats the reader in its corner`, () => {
        const boxes = layoutTiles([...others(1), me], WINDOW);
        expect(boxes.get(`p0`)).toEqual({ left: 0, top: 0, ...WINDOW });
        const own = boxes.get(`me`)!;
        expect(inside(own, WINDOW)).toBe(true);
        expect(own.width).toBeLessThan(WINDOW.width / 4);
    });

    it.each([2, 3, 4, 5, 6, 7, 8])(`fits %d alike into a window and onto a phone, none over another`, (count) => {
        for (const room of [WINDOW, PHONE]) {
            const boxes = [...layoutTiles([...others(count - 1), me], room).values()];
            // two are the pair above
            if (count > 2) {
                expect(boxes).toHaveLength(count);
                expect(boxes.every((box) => inside(box, room))).toBe(true);
                expect(boxes.some((box, at) => boxes.some((other, to) => to > at && overlap(box, other)))).toBe(false);
                expect(new Set(boxes.map((box) => Math.round(box.width))).size).toBe(1);
            }
        }
    });

    it(`stacks two on a phone and puts them side by side in a window`, () => {
        const pair = (room: Room): Box[] => [...layoutTiles(others(2), room).values()];
        const [first, second] = pair(PHONE);
        expect(first!.left).toBe(second!.left);
        const [left, right] = pair(WINDOW);
        expect(left!.top).toBe(right!.top);
    });

    it.each([1, 3, 7])(`leaves one enlarged most of the room, the %d others along its edge`, (count) => {
        for (const room of [WINDOW, PHONE]) {
            const boxes = layoutTiles([{ key: `screen`, own: false }, ...others(count)], room, `screen`);
            const large = boxes.get(`screen`)!;
            const rest = [...boxes].filter(([key]) => key !== `screen`).map(([, box]) => box);
            expect(large.width * large.height).toBeGreaterThan(room.width * room.height * 0.6);
            expect(rest.every((box) => inside(box, room) && !overlap(box, large))).toBe(true);
        }
    });

    it(`says nothing of a stage not measured yet`, () => {
        expect(layoutTiles(others(2), { width: 0, height: 0 }).size).toBe(0);
    });
});

describe(`a picture in its tile`, () => {
    const camera: Room = { width: 1280, height: 720 };

    it(`fills a tile of about its shape, and is shown whole where filling would cut it in half`, () => {
        expect(fillsTile(camera, { width: 600, height: 400 })).toBe(true);
        expect(fillsTile(camera, PHONE)).toBe(false);
    });

    it(`asks for the lines it is drawn over and no more`, () => {
        expect(linesDrawn(camera, { width: 640, height: 360 }, true)).toBe(360);
        expect(linesDrawn(camera, { width: 390, height: 640 }, false)).toBe(219);
        // cut at the sides, its height is what fills
        expect(linesDrawn(camera, { width: 300, height: 360 }, true)).toBe(360);
    });
});
