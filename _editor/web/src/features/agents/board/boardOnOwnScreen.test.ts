// The board on Intentic OS's screen, where System is Sunset. What the app says of that screen is read as skins/useSkin.ts
// loads, so it is said here before anything of the app is imported.
import "@intentic/testing/dom";
import { stubGlobal } from "@intentic/testing/bun";

stubGlobal(`__INTENTIC_DESKTOP__`, { osScreen: true });
const { freshBoards, mountBoard, settle } = await import("../../../testing/mountedBoard");
const { useSkin } = await import("../../../skins/useSkin");

beforeEach(() => localStorage.clear());
freshBoards();

it(`lights Sunset's picture under System as under Sunset, and under no other look`, async () => {
    const { setLook } = useSkin();
    setLook(`system`);
    const board = await mountBoard();
    const lit = async (look: Parameters<typeof setLook>[0]): Promise<boolean> => {
        setLook(look);
        await settle();
        return board.querySelector(`.board-light`) !== null;
    };

    expect([await lit(`system`), await lit(`sunset`), await lit(`dark`), await lit(`light`)]).toEqual([true, true, false, false]);
});
