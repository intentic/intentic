// castd's exact pixels across a network: each tile drawn after the frames sent before it, whatever a frame sent after it
// drew left out, and each message answered once, by its frame's id.
import type { BitmapLike } from "./decodeSeams";
import { outside, packedTiles } from "./packedTiles";
import type { PackedTile, PictureRect } from "../mediaHeader";

const TILE: PictureRect = { x: 100, y: 50, width: 40, height: 20 };

const area = (rects: readonly PictureRect[]): number => rects.reduce((sum, rect) => sum + rect.width * rect.height, 0);

it("cuts a hole out of a rectangle, whichever side it is on", () => {
    expect(outside(TILE, { x: 0, y: 0, width: 100, height: 200 })).toEqual([TILE]);
    expect(outside(TILE, { x: 0, y: 0, width: 200, height: 200 })).toEqual([]);
    expect(outside(TILE, { x: 110, y: 55, width: 10, height: 5 })).toEqual([
        { x: 100, y: 50, width: 40, height: 5 },
        { x: 100, y: 55, width: 10, height: 5 },
        { x: 120, y: 55, width: 20, height: 5 },
        { x: 100, y: 60, width: 40, height: 10 },
    ]);
    // Over its right end alone.
    expect(outside(TILE, { x: 130, y: 0, width: 50, height: 200 })).toEqual([{ x: 100, y: 50, width: 30, height: 20 }]);
});

const harness = () => {
    const unpacking: { readonly png: Uint8Array; readonly done: (bitmap: BitmapLike) => void; readonly fail: () => void }[] = [];
    const waiting: { readonly id: number; readonly run: () => void }[] = [];
    const drawn: { readonly at: PictureRect; readonly parts: readonly PictureRect[] }[] = [];
    const copied: { readonly id: number; readonly heldMs: number }[] = [];
    const clock = { now: 1000 };
    const closed: BitmapLike[] = [];
    const tiles = packedTiles(
        {
            bitmap: (png) => new Promise((resolve, reject) => unpacking.push({ png, done: resolve, fail: () => reject(new Error(`not a PNG`)) })),
            now: () => clock.now,
        },
        { after: (id, run) => waiting.push({ id, run }) },
        { draw: (_, at, parts) => drawn.push({ at, parts }), copied: (id, heldMs) => copied.push({ id, heldMs }) },
    );
    const bitmap = (): BitmapLike => {
        const made: BitmapLike = { width: 1, height: 1, close: () => closed.push(made) };
        return made;
    };
    const settle = async (): Promise<void> => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { tiles, clock, unpacking, waiting, drawn, copied, closed, bitmap, settle };
};

const tile = (rect: PictureRect): PackedTile => ({ rect, png: new Uint8Array([1]) });

it("starts unpacking at once, draws once the frames before it are drawn, and answers once with how long it held it", async () => {
    const { tiles, clock, unpacking, waiting, drawn, copied, closed, bitmap, settle } = harness();
    tiles.push(7, [tile(TILE), tile({ ...TILE, x: 300 })]);
    expect(unpacking).toHaveLength(2);
    unpacking.forEach(({ done }) => done(bitmap()));
    await settle();
    expect([drawn, copied]).toEqual([[], []]);
    expect(waiting.map(({ id }) => id)).toEqual([7]);
    clock.now = 1012;
    waiting[0]!.run();
    await settle();
    expect(drawn).toEqual([
        { at: TILE, parts: [TILE] },
        { at: { ...TILE, x: 300 }, parts: [{ ...TILE, x: 300 }] },
    ]);
    expect(copied).toEqual([{ id: 7, heldMs: 12 }]);
    expect(closed).toHaveLength(2);
});

it("leaves out of a tile what a later frame drew while it was being unpacked, and nothing an earlier one did", async () => {
    const { tiles, unpacking, waiting, drawn, bitmap, settle } = harness();
    tiles.push(0xffff_ffff, [tile(TILE)]);
    // The frame it follows, still decoding as it came; then the next, whose id wrapped, in two places.
    tiles.drew(0xffff_ffff, [TILE]);
    waiting[0]!.run();
    tiles.drew(0, [
        { x: 100, y: 50, width: 16, height: 20 },
        { x: 0, y: 0, width: 16, height: 16 },
    ]);
    unpacking[0]!.done(bitmap());
    await settle();
    expect(drawn).toEqual([{ at: TILE, parts: [{ x: 116, y: 50, width: 24, height: 20 }] }]);
    // One that drew all of its rows.
    tiles.push(1, [tile(TILE)]);
    waiting[1]!.run();
    tiles.drew(2, [{ x: 0, y: 0, width: 1000, height: 60 }]);
    unpacking[1]!.done(bitmap());
    await settle();
    expect(drawn[1]?.parts).toEqual([{ x: 100, y: 60, width: 40, height: 10 }]);
    expect(area(drawn[1]?.parts ?? [])).toBe(400);
});

it("draws and answers nothing of a stream that started over, and answers for a tile the browser cannot unpack", async () => {
    const { tiles, unpacking, waiting, drawn, copied, closed, bitmap, settle } = harness();
    tiles.push(3, [tile(TILE)]);
    waiting[0]!.run();
    tiles.drop();
    unpacking[0]!.done(bitmap());
    await settle();
    expect([drawn, copied]).toEqual([[], []]);
    expect(closed).toHaveLength(1);
    tiles.push(4, [tile(TILE)]);
    waiting[1]!.run();
    unpacking[1]!.fail();
    await settle();
    expect([drawn, copied]).toEqual([[], [{ id: 4, heldMs: 0 }]]);
});
