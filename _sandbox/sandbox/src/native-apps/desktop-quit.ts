import type { AppStopped, AppStopWindow } from "@intentic/sandbox-contract/schemas/native-apps";
import { errnoCode } from "@intentic/base/errors";
import { closeDesktopWindow, runningDesktop } from "../desktop/agent-desktop.js";
import { windowKind } from "./debian/open.js";
import { processTable } from "./debian/system.js";
import { quit, type QuitPlace, type QuitWindow } from "./quit.js";
import { AppRefusal } from "./source.js";

// What a quit reads and does in this sandbox (quit.ts): its process table, and the windows of the desktop its apps and
// its agent's programs share, never starting that desktop to look.

const windows = async (): Promise<readonly QuitWindow[]> => {
    const desk = await runningDesktop();
    if (desk === undefined) {
        return [];
    }
    // allow(silent-catch): a desktop that lists no windows has none a quit could close; the app then answers that it still runs.
    const listed = await desk.screen.windows().catch(() => []);
    return Promise.all(listed.map(async ({ id, pid }) => ({ id, pid, over: (await windowKind(desk.display.name, id)) !== "main" })));
};

export const desktopQuit: QuitPlace = {
    processes: () => processTable(),
    windows,
    close: closeDesktopWindow,
    signal: (pid, signal) => {
        try {
            process.kill(pid, signal);
        } catch (error) {
            // Ended since the table was read.
            if (errnoCode(error) !== "ESRCH") {
                throw error;
            }
        }
    },
};

/** Quits the app a window of the sandbox desktop belongs to, whichever program that is. */
export const stopWindow = async ({ window, force }: AppStopWindow, place: QuitPlace = desktopQuit): Promise<AppStopped> => {
    const named = (await place.windows()).find((each) => Number(each.id) === Number(window));
    if (named === undefined) {
        throw new AppRefusal("unknown", "That window has closed already.");
    }
    if (named.pid === undefined) {
        throw new AppRefusal("refused", "That window does not say which program it belongs to: take control and close it there.");
    }
    const { pid } = named;
    return quit(place, () => [pid], force === true);
};
