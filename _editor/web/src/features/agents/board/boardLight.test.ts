import "@intentic/testing/dom";
import { useSkin } from "../../../skins/useSkin";
import { freshBoards, mountBoard, settle } from "../../../testing/mountedBoard";

freshBoards();

it(`lights Sunset's picture under Sunset and under no other look`, async () => {
    const { setLook } = useSkin();
    setLook(`sunset`);
    const board = await mountBoard();
    const lit = async (look: Parameters<typeof setLook>[0]): Promise<boolean> => {
        setLook(look);
        await settle();
        return board.querySelector(`.board-light`) !== null;
    };

    expect([await lit(`sunset`), await lit(`dark`), await lit(`light`), await lit(`silver`)]).toEqual([true, false, false, false]);
});
