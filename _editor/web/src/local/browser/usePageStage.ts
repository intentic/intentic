import { within } from "@intentic/base/async";
import { type ComputedRef, onBeforeUnmount, onMounted, type ShallowRef, watch } from "vue";
import type { LocalBrowserCut, LocalBrowserHost, LocalBrowserPlace, LocalBrowserRoomPlace, LocalBrowserRow } from "../../app/environments/localHost";
import { isHint, overlaps, useCovers } from "./coverOf";
import { type RoomFrame, roomPlaceOf } from "./desk/roomFrame";
import { useDialogsOver } from "./dialogsOver";
import { useLeaving } from "./leaving";
import { allPresented, presented } from "./presented";
import { draw, imageOf } from "./stills";

// THE RECTANGLE WHAT IS IN FRONT IS LAID OVER, one tab or a few side by side: said to the app as this page's layout moves,
// with what of this page's lies over it, and which of those tabs this page draws itself. Whatever is said is said so that
// nobody sees it happen: a part of the page is cut out once what is to be seen there is drawn, and given back the moment it
// is not (leaving.ts).
//
// A PROGRAM'S WINDOW is the system's, and lies over all of this page's whatever engine draws that. While anything hangs there
// the app has a hole cut in it along that and its shade (its shell/programs.rs), and the rest of it goes on. In the hole this
// page is seen, so its pane has a picture of the window by then, and this page one of the dialogs over it (dialogsOver.ts).
//
// THE PERSON'S ASSISTANT IS IN A PAGE OF ITS OWN, which is no tab's (desk/): on Intentic OS's desktop, or over what is in front.
// Where this page has room for it is said with the rest, so that the desktop comes and goes all at once.

// Past this a dialog matters more than what is behind it.
const PICTURE_MS = 300;
// How long a program's window may take to be whole again over the picture of it.
const BACK_MS = 250;

/** One of the tabs in front. */
export interface StagePane {
    readonly id: number;
    /** This page draws what is seen there: a new tab, a document. */
    readonly drawn: boolean;
    readonly program: boolean;
    /** This page keeps a row over it. */
    readonly row: boolean;
}

/** How high the bar over them is, and whether it is away (fold/useFold.ts). */
export type StageBar = Required<Pick<LocalBrowserPlace, `bar` | `folded`>>;

/** Where `element` is drawn on this page, as the app lays a webview over it. */
export const placeOf = (element: HTMLElement): LocalBrowserPlace => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height, viewport: window.innerWidth, tall: window.innerHeight };
};

const boxOf = ({ x, y, width, height }: LocalBrowserCut): { left: number; top: number; right: number; bottom: number } => ({
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
});

/** The parts cut out both `before` and `now`: what can be said at once, before the frame that draws the rest of `now`. */
export const keptCuts = (before: readonly LocalBrowserCut[], now: readonly LocalBrowserCut[]): readonly LocalBrowserCut[] =>
    now.flatMap((cut) => {
        const box = boxOf(cut);
        const old = before.map(boxOf).find((other) => overlaps(other, box));
        if (old === undefined) {
            return [];
        }
        const [x, y] = [Math.max(old.left, box.left), Math.max(old.top, box.top)];
        return [{ x, y, width: Math.min(old.right, box.right) - x, height: Math.min(old.bottom, box.bottom) - y, round: cut.round }];
    });

/** How much of the rows of `now` was kept `before` too: a page makes room for one once that is drawn, and takes it back at once. */
const keptRows = (before: readonly LocalBrowserRow[], now: readonly LocalBrowserRow[]): readonly LocalBrowserRow[] => {
    const old = new Map(before);
    return now.flatMap(([id, high]) => (old.has(id) ? [[id, Math.min(high, old.get(id) ?? 0)] as const] : []));
};

interface Said {
    readonly place: LocalBrowserPlace | undefined;
    readonly cuts: readonly LocalBrowserCut[];
    readonly tabs: readonly number[];
    readonly own: readonly number[];
    readonly rows: readonly LocalBrowserRow[];
    readonly hanging: readonly LocalBrowserCut[];
    readonly room?: LocalBrowserRoomPlace | undefined;
}

const same = (one: Said | undefined, other: Said): boolean => JSON.stringify(one) === JSON.stringify(other);

const isSame = (one: readonly LocalBrowserCut[], other: readonly LocalBrowserCut[]): boolean => JSON.stringify(one) === JSON.stringify(other);

/** Where a program's window begins that is this large: in the middle of its place, or at its corner where it is larger, as the
 *  app has it (its shell/programs.rs). */
const middleOf = (size: number): string => `max(0px, round(down, 50% - ${size / 2}px, 1px))`;

/** A window's picture is as large as that is. A page's is in the screen's pixels, and fills its place. */
const stand = ({ style }: HTMLCanvasElement, { width, height }: ImageBitmap, isWindow: boolean): void => {
    [style.left, style.top] = isWindow ? [middleOf(width), middleOf(height)] : [``, ``];
};

/** Calls `moved` each time `stage`, the room or the window is another size, for as long as the component is up. */
const useMoves = (stage: Readonly<ShallowRef<HTMLElement | null>>, room: () => RoomFrame | undefined, moved: () => void): void => {
    const sizes = new ResizeObserver(moved);
    watch(room, (now, before) => {
        if (before !== undefined && before.element !== now?.element) {
            sizes.unobserve(before.element);
        }
        if (now !== undefined) {
            sizes.observe(now.element);
        }
    });
    onMounted(() => {
        if (stage.value !== null) {
            sizes.observe(stage.value);
        }
        window.addEventListener(`resize`, moved);
    });
    onBeforeUnmount(() => {
        sizes.disconnect();
        window.removeEventListener(`resize`, moved);
    });
};

export const usePageStage = (
    host: Pick<LocalBrowserHost, `place` | `picture` | `dialogs` | `onDialogs` | `seesThrough`>,
    stage: Readonly<ShallowRef<HTMLElement | null>>,
    /** The tabs in front, left to right. */
    panes: ComputedRef<readonly StagePane[]>,
    /** Where tab `id`'s picture is drawn, while something stands over it that it cannot be seen behind. */
    stillOf: (id: number) => HTMLCanvasElement | null | undefined,
    /** And where the dialogs over them are: over all of this page. */
    dialogs: Readonly<ShallowRef<HTMLCanvasElement | null>>,
    /** How high the row over tab `id`'s page is. */
    rowOf: (id: number) => number,
    /** Tab `id` is laid where it was not. */
    laid: (id: number) => void,
    /** The bar over them. */
    bar: () => StageBar,
    /** What of this page the assistant is laid over. */
    room: () => RoomFrame | undefined = () => undefined,
): void => {
    const isLaid = (pane: StagePane): boolean => !pane.drawn;
    const leaving = useLeaving();
    // Nothing is put back where no web page is about to be seen in its place: this page is seen through, or draws there itself.
    const covers = useCovers(
        stage,
        host.seesThrough === true ? undefined : { ...leaving, hold: (records) => (panes.value.some(isLaid) ? leaving.hold(records) : undefined) },
    );
    // What a program's window has a hole for: a tooltip gives way to it.
    const overPrograms = (): readonly LocalBrowserCut[] =>
        covers.value.surfaces.flatMap((surface, at) => (isHint(surface) ? [] : covers.value.cuts.slice(at, at + 1)));
    // Seen through its shade, a dialog has the page itself behind it, and no program's window.
    const isStilled = (pane: StagePane): boolean =>
        isLaid(pane) && (pane.program ? overPrograms().length > 0 : covers.value.whole && host.seesThrough !== true);
    let said: Said | undefined;
    // What the app was told last, once it is done with it: it hears what is said at the same time in any order, and an older
    // word heard last would stay.
    let heard: Promise<void> = Promise.resolve();
    const tell = (now: Said): Promise<void> => {
        const place = (): Promise<void> => host.place(now.place, now.cuts, now.tabs, now.own, now.rows, now.hanging, now.room);
        heard = heard.then(place, place);
        return heard;
    };
    // The state asked for last: what an older one still waits for is dropped.
    let turn = 0;
    const stills = new Set<number>();
    const over = useDialogsOver(host, dialogs, overPrograms, BACK_MS);

    const say = async (now: Said): Promise<void> => {
        const release = leaving.release();
        if (!same(said, now)) {
            const isUp = (id: number, one: Said | undefined): boolean => one?.place !== undefined && one.tabs.includes(id) && !one.own.includes(id);
            const before = said;
            said = now;
            await tell(now);
            now.tabs.filter((id) => isUp(id, now) && !isUp(id, before)).forEach(laid);
        }
        void release();
    };
    const drop = (id: number): void => {
        const canvas = stillOf(id);
        stills.delete(id);
        if (canvas !== null && canvas !== undefined) {
            canvas.hidden = true;
        }
    };
    // The tabs whose picture is wanted as of now.
    let wanted: readonly number[] = [];
    // One that comes too late for the dialog to wait for is put up all the same: round that, there is only the wallpaper till then.
    const still = ({ id, program }: StagePane, own: number): Promise<void> => {
        const put = async (): Promise<void> => {
            const image = await imageOf(host.picture(id));
            const canvas = stillOf(id);
            const isWanted = own === turn || (wanted.includes(id) && !stills.has(id));
            if (isWanted && image !== undefined && canvas !== null && canvas !== undefined) {
                stills.add(id);
                stand(canvas, image, program);
                await draw(canvas, image);
            }
            image?.close();
        };
        return within(put(), PICTURE_MS, undefined);
    };
    // Pictures nothing hangs over any more go once what they are of is there: a page is as soon as it is said, a program's window
    // a moment later. One whose tab is no longer in front, or that this page draws something in the place of now, goes at once.
    const dropped = (own: number, now: readonly StagePane[], stilled: readonly number[]): void => {
        const done = [...stills].filter((id) => !stilled.includes(id));
        const isBack = (id: number): boolean => now.some((pane) => pane.id === id && pane.program && !pane.drawn);
        done.filter((id) => !isBack(id)).forEach(drop);
        const programs = done.filter(isBack);
        if (own === turn && !now.some((pane) => pane.program && stilled.includes(pane.id))) {
            over.putAway(isBack);
        }
        if (programs.length > 0) {
            setTimeout(() => own === turn && programs.forEach(drop), BACK_MS);
        }
    };

    const settle = async (): Promise<void> => {
        turn += 1;
        const own = turn;
        const element = stage.value;
        if (element === null || panes.value.length === 0) {
            wanted = [];
            over.end();
            over.putAway(() => false);
            return;
        }
        const now = panes.value;
        const { cuts: covered, surfaces } = covers.value;
        const placeNow = (): LocalBrowserPlace => ({ ...placeOf(element), ...bar() });
        const place = placeNow();
        const tabs = now.map(({ id }) => id);
        const pictured = now.filter(isStilled);
        const stilled = pictured.map(({ id }) => id);
        wanted = stilled;
        const programs = pictured.filter(({ program }) => program).map(({ id }) => id);
        if (programs.length === 0) {
            // Before the app hears so: whatever hangs there next is over them as they are by then.
            over.end();
        }
        const away = now.filter((pane) => pane.drawn || isStilled(pane)).map(({ id }) => id);
        const assistant = roomPlaceOf(room());
        // Nothing is cut out of a page that is not there.
        const cuts = away.length === now.length && assistant === undefined ? [] : covered;
        const hanging = programs.length === 0 ? [] : overPrograms();
        const kept = host.seesThrough === true ? cuts : keptCuts(said?.cuts ?? [], cuts);
        const rows = now.filter((pane) => pane.row && !pane.drawn).map(({ id }) => [id, rowOf(id)] as const);
        const roomy = keptRows(said?.rows ?? [], rows);
        // What this page draws in place of a page is there before that goes, and until then the page is.
        const gone = away.filter((id) => said?.own.includes(id));
        const drawn = Promise.all([
            ...(isSame(kept, cuts) ? [] : surfaces.map(presented)),
            ...(now.some((pane) => pane.drawn && !gone.includes(pane.id)) || JSON.stringify(roomy) !== JSON.stringify(rows)
                ? [presented(element)]
                : []),
            ...(assistant?.over === true && said?.room === undefined ? surfaces.map(presented) : []),
            // One away already has its picture up, but for a tab this page drew something in the place of until now.
            ...pictured.filter(({ id }) => !gone.includes(id) || !stills.has(id)).map((pane) => still(pane, own)),
            ...(programs.length === 0 ? [] : [within(over.show(programs, JSON.stringify(place)), PICTURE_MS, undefined)]),
        ]);
        if (away.length < now.length) {
            // What the assistant stands on is drawn before it comes, and it goes before that does.
            await say({ place, cuts: kept, tabs, own: gone, rows: roomy, hanging, room: said?.room === undefined ? undefined : assistant });
        }
        if (own === turn) {
            await drawn;
            // A hole in a window before then shows what was under that, for as long as the first menu takes to be drawn.
            if (own === turn && programs.some((id) => !gone.includes(id))) {
                await allPresented(element);
            }
        }
        if (own === turn) {
            const there = placeNow();
            await say({ place: there, cuts, tabs, own: away, rows, hanging, room: roomPlaceOf(room()) });
            over.follow(JSON.stringify(there));
            dropped(own, now, stilled);
        }
    };
    const soon = (): void => void settle().catch((error: unknown) => console.warn(`browser: the page could not be placed`, error));
    // Moved without a word: only what is on screen follows, a still page waits for its dialog to go.
    const moved = (): void => {
        if (room() !== undefined || panes.value.some((pane) => isLaid(pane) && (pane.program || !isStilled(pane)))) {
            soon();
        }
    };

    // The bar may come, or go, and leave the rectangle as large as it was.
    watch([panes, covers, () => bar().bar, () => bar().folded, room], soon, { flush: `post` });
    useMoves(stage, room, moved);
    onMounted(soon);
    onBeforeUnmount(() => {
        turn += 1;
        wanted = [];
        void say({ place: undefined, cuts: [], tabs: [], own: [], rows: [], hanging: [] });
    });
};
