import type { ShareTurn } from "@intentic/sandbox-contract/schemas/share";
import { tick, tickAll } from "./shareTurns";

const turns: ShareTurn[] = [`a`, `b`, `c`, `d`].map((id) => ({ id, text: `prompt ${id}`, rows: 2 }));

// What a share carries is what is ticked: a turn unticked must never go out with it.
it.each([
    [`one box unticked`, tick(turns, undefined, 1, false), [`a`, `c`, `d`]],
    [`every box between a Shift press and the one before it`, tick(turns, undefined, 3, false, 1), [`a`]],
    [`the same upwards, in the conversation's order`, tick(turns, [`d`], 0, true, 1), [`a`, `b`, `d`]],
    [`the last box ticked again, which names none`, tick(turns, [`a`, `b`, `c`], 3, true), undefined],
    [`none`, tickAll(turns, false), []],
    [`all`, tickAll(turns, true), undefined],
])(`names the turns ticked: %s`, (_case, picked, named) => {
    expect(picked).toEqual(named);
});
