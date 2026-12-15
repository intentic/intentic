import type { ShareTurn } from "@intentic/sandbox-contract/schemas/share";
import { pickedOf, pickedSet, tick, tickAll } from "./shareTurns";

const turns: ShareTurn[] = [`a`, `b`, `c`, `d`].map((id) => ({ id, text: `prompt ${id}`, rows: 2 }));

describe(`the turns a share carries`, () => {
    it(`starts with every turn ticked, which names none`, () => {
        expect([...pickedSet(turns, undefined)]).toEqual([`a`, `b`, `c`, `d`]);
        expect(pickedOf(turns, new Set([`d`, `c`, `b`, `a`]))).toBeUndefined();
    });

    it(`names the ticked turns in the conversation's order once one is unticked`, () => {
        expect(tick(turns, undefined, 1, false)).toEqual([`a`, `c`, `d`]);
        expect(pickedOf(turns, new Set([`d`, `a`]))).toEqual([`a`, `d`]);
    });

    it(`turns every box between a Shift press and the one before it the same way`, () => {
        expect(tick(turns, undefined, 3, false, 1)).toEqual([`a`]);
        expect(tick(turns, [`a`], 0, true, 2)).toEqual([`a`, `b`, `c`]);
    });

    it(`goes back to naming none when the last box is ticked again`, () => {
        expect(tick(turns, [`a`, `b`, `c`], 3, true)).toBeUndefined();
    });

    it(`ticks all or none with the all-box`, () => {
        expect(tickAll(turns, false)).toEqual([]);
        expect(tickAll(turns, true)).toBeUndefined();
    });
});
