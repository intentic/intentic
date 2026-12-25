import { within } from "@intentic/base/async";
import { type ComputedRef, onBeforeUnmount, onMounted, type ShallowRef, watch } from "vue";
import type { LocalBrowserCut, LocalBrowserHost, LocalBrowserPlace } from "../../app/environments/localHost";
import { afterPaint } from "../../lib/afterPaint";
import { overlaps, useCovers } from "./coverOf";
import { useLeaving } from "./leaving";
import { presented } from "./presented";

// THE RECTANGLE THE WEB PAGE IS LAID OVER: said to the app as this page's layout moves, with what of this page's lies over
// it, and taken back while this page draws there itself. Whatever is said is said so that nobody sees it happen: a part of
// the page is cut out once what is to be seen there is drawn, and given back the moment it is not (leaving.ts).

// Past this a dialog matters more than what is behind it.
const PICTURE_MS = 300;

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

interface Said {
    readonly place: LocalBrowserPlace | undefined;
    readonly cuts: readonly LocalBrowserCut[];
    readonly tab: number | undefined;
}

const same = (one: Said | undefined, other: Said): boolean => JSON.stringify(one) === JSON.stringify(other);

const isSame = (one: readonly LocalBrowserCut[], other: readonly LocalBrowserCut[]): boolean => JSON.stringify(one) === JSON.stringify(other);

/** The page's picture, ready to be drawn; none where it is late or will not be read, and the dialog is shown without. */
const imageOf = async (picture: Promise<Blob | undefined>): Promise<ImageBitmap | undefined> => {
    try {
        const taken = await within(picture, PICTURE_MS, undefined);
        return taken === undefined ? undefined : await createImageBitmap(taken);
    } catch (error) {
        console.warn(`browser: the page's picture could not be drawn`, error);
        return undefined;
    }
};

const draw = async (canvas: HTMLCanvasElement, image: ImageBitmap): Promise<void> => {
    [canvas.width, canvas.height] = [image.width, image.height];
    canvas.getContext(`2d`)?.drawImage(image, 0, 0);
    canvas.hidden = false;
    await afterPaint();
};

/** Calls `moved` each time `stage` or the window is another size, for as long as the component is up. */
const useMoves = (stage: Readonly<ShallowRef<HTMLElement | null>>, moved: () => void): void => {
    const sizes = new ResizeObserver(moved);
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
    host: Pick<LocalBrowserHost, `place` | `picture` | `seesThrough`>,
    stage: Readonly<ShallowRef<HTMLElement | null>>,
    /** Where the page's picture is drawn, while a dialog that takes the window stands over it. */
    still: Readonly<ShallowRef<HTMLCanvasElement | null>>,
    /** Whether there is a page to lay there; a new tab and the history are this page's own. */
    wanted: ComputedRef<boolean>,
    /** The tab in front. */
    tab: ComputedRef<number | undefined>,
    /** The page is on screen where it was not. */
    laid: () => void,
): void => {
    const leaving = useLeaving();
    // Nothing is put back where no web page is about to be seen in its place: this page is seen through, or draws there itself.
    const covers = useCovers(
        stage,
        host.seesThrough === true ? undefined : { ...leaving, hold: (records) => (wanted.value ? leaving.hold(records) : undefined) },
    );
    // Seen through its shade, a dialog has the page itself behind it.
    const isStilled = (): boolean => covers.value.whole && host.seesThrough !== true;
    let said: Said | undefined;
    // The state asked for last: what an older one still waits for is dropped.
    let turn = 0;

    const say = async (place: LocalBrowserPlace | undefined, cuts: readonly LocalBrowserCut[] = []): Promise<void> => {
        const now: Said = { place, cuts, tab: tab.value };
        const release = leaving.release();
        if (!same(said, now)) {
            const back = said?.place === undefined && place !== undefined;
            said = now;
            await host.place(place, cuts, now.tab);
            if (back) {
                laid();
            }
        }
        void release();
    };
    const drop = (): void => {
        if (still.value !== null) {
            still.value.hidden = true;
        }
    };
    const stillness = async (own: number): Promise<void> => {
        const image = await imageOf(host.picture());
        const canvas = still.value;
        if (own === turn && image !== undefined && canvas !== null) {
            await draw(canvas, image);
        }
        image?.close();
        if (own === turn) {
            await say(undefined);
        }
    };
    // What this page draws there is there before the web page over it goes.
    const lift = async (own: number, element: HTMLElement | null): Promise<void> => {
        await (element === null ? afterPaint() : presented(element));
        if (own === turn) {
            await say(undefined);
            drop();
        }
    };
    const lay = async (own: number, element: HTMLElement): Promise<void> => {
        const { cuts, surfaces } = covers.value;
        if (host.seesThrough === true) {
            // Nothing is cut out of the page, so there is no hole to see before what goes there is drawn.
            await say(placeOf(element), cuts);
            return;
        }
        const drawn = Promise.all(surfaces.map(presented));
        const kept = keptCuts(said?.cuts ?? [], cuts);
        await say(placeOf(element), kept);
        if (own !== turn || (isSame(kept, cuts) && still.value?.hidden !== false)) {
            return;
        }
        await drawn;
        if (own === turn) {
            await say(placeOf(element), cuts);
            drop();
        }
    };
    const settle = async (): Promise<void> => {
        turn += 1;
        const element = stage.value;
        if (!wanted.value || element === null) {
            await lift(turn, element);
        } else if (!isStilled()) {
            await lay(turn, element);
        } else if (said?.place !== undefined) {
            await stillness(turn);
        }
    };
    const soon = (): void => void settle().catch((error: unknown) => console.warn(`browser: the page could not be placed`, error));
    // Moved without a word: only a page that is on screen follows, a still one waits for its dialog to go.
    const moved = (): void => {
        if (wanted.value && !isStilled()) {
            soon();
        }
    };

    watch([wanted, covers, tab], soon, { flush: `post` });
    useMoves(stage, moved);
    onMounted(soon);
    onBeforeUnmount(() => {
        turn += 1;
        void say(undefined);
    });
};
