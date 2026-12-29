import { onScopeDispose, type ShallowRef } from "vue";
import type { LocalBrowserCut, LocalBrowserHost } from "../../app/environments/localHost";
import { draw, imageOf } from "./stills";

// THE DIALOGS OVER A PROGRAM'S WINDOW, while this page has a picture of that (usePageStage.ts). Each is a window of its own and
// no larger than its app made it: it may lie past its pane, over the one beside it or over the strip. So all there are over
// the windows in front are one picture as large as this page, over whatever else it draws and under what hangs there.
//
// One may come up meanwhile, or go: what a panel is open over goes on. And one that lies across two monitors is over this page
// too while its window is on the other's, where something hangs: that is for the app to say (its shell/programs.rs).

// A window that has just opened may have drawn nothing yet, and draws the rest once it was looked at.
const DRAWN_MS = 400;

export interface DialogsOver {
    /** Those over the windows of tabs `ids`, which the app has `at` this place, are to be seen: resolves once they are. */
    readonly show: (ids: readonly number[], at: string) => Promise<void>;
    /** The app has the windows `at` this place by now. */
    readonly follow: (at: string) => void;
    /** The windows themselves are to be seen again: what is drawn of them is of before that. */
    readonly end: () => void;
    /** They are, in a moment: those whose tab `isBack`, and nothing is seen of any other's. */
    readonly putAway: (isBack: (id: number) => boolean) => void;
}

export const useDialogsOver = (
    host: Pick<LocalBrowserHost, `dialogs` | `onDialogs`>,
    canvas: Readonly<ShallowRef<HTMLCanvasElement | null>>,
    /** Where something hangs over programs' windows. */
    hanging: () => readonly LocalBrowserCut[],
    /** How long a window may take to be back over the picture of it. */
    backMs: number,
): DialogsOver => {
    let up: { readonly ids: readonly number[]; readonly at: string; done: Promise<void> } | undefined;
    // Whose are drawn, which may be on their way out.
    let drawn: readonly number[] = [];
    // The picture asked for last: an older one that comes after it is dropped.
    let turn = 0;
    let going: ReturnType<typeof setTimeout> | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;

    const clear = (): void => {
        drawn = [];
        if (canvas.value !== null) {
            canvas.value.hidden = true;
        }
    };
    const goes = (): void => {
        clearTimeout(going);
        going = setTimeout(clear, backMs);
    };
    const take = async (ids: readonly number[]): Promise<void> => {
        turn += 1;
        const own = turn;
        const image = await imageOf(host.dialogs(ids, hanging()));
        if (own === turn && canvas.value !== null) {
            if (image !== undefined) {
                clearTimeout(going);
                drawn = ids;
                await draw(canvas.value, image);
            } else if (up === undefined) {
                goes();
            } else {
                clear();
            }
        }
        image?.close();
    };
    const start = (ids: readonly number[], at: string): Promise<void> => {
        clearTimeout(going);
        // Those of a tab that is no longer in front are over nothing of theirs.
        if (drawn.some((id) => !ids.includes(id))) {
            clear();
        }
        up = { ids, at, done: take(ids) };
        return up.done;
    };
    const quiet = host.onDialogs(() => {
        const now = up;
        const done = take(now?.ids ?? []);
        if (now !== undefined) {
            now.done = done;
        }
        clearTimeout(again);
        again = setTimeout(() => void take(up?.ids ?? []), DRAWN_MS);
    });
    const end = (): void => {
        if (up !== undefined) {
            up = undefined;
            turn += 1;
            clearTimeout(again);
        }
    };
    onScopeDispose(() => {
        quiet();
        turn += 1;
        clearTimeout(going);
        clearTimeout(again);
    });
    return {
        show: (ids, at) => (up !== undefined && up.ids.join() === ids.join() ? up.done : start(ids, at)),
        follow: (at) => {
            if (up !== undefined && up.at !== at) {
                void start(up.ids, at);
            }
        },
        end,
        putAway: (isBack) => {
            if (!drawn.every(isBack)) {
                clearTimeout(going);
                clear();
            } else if (drawn.length > 0) {
                goes();
            }
        },
    };
};
