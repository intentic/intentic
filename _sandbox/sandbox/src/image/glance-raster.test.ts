// @ts-expect-error -- hand-written .mjs run by bin/glance as it is, so it has no types.
import { fitRows } from "../../bin/glance-raster.mjs";

// Pictures of mixed shapes in rows, one scale for all: what `preview demo <page>` puts its desktop and phone shots on.
interface Cell {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const budget = { maxSide: 2_000, maxPixels: 2_400_000 };

test("rows keep every picture's shape at one scale, inside the budget, in order and apart", () => {
    const sizes = [DESKTOP, DESKTOP, DESKTOP, PHONE, PHONE, PHONE];
    const { cells, scale, width, height } = fitRows(sizes, { budget }) as {
        readonly cells: readonly Cell[];
        readonly scale: number;
        readonly width: number;
        readonly height: number;
    };
    expect(cells.map((cell) => [cell.width, cell.height])).toEqual(
        sizes.map((size) => [Math.round(size.width * scale), Math.round(size.height * scale)]),
    );
    expect(Math.max(width, height)).toBeLessThanOrEqual(2_000);
    expect(width * height).toBeLessThanOrEqual(2_400_000);
    for (const [index, cell] of cells.entries()) {
        expect(cell.x + cell.width).toBeLessThanOrEqual(width);
        expect(cell.y + cell.height).toBeLessThan(height);
        const next = cells[index + 1];
        // Beside the last one, or on a row below all of it.
        expect(next === undefined || next.x >= cell.x + cell.width || next.y > cell.y + cell.height).toBe(true);
    }
});

test("one that fits is left at its own size", () => {
    expect(fitRows([PHONE], { budget }).scale).toBe(1);
});
