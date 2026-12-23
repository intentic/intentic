import { within } from "@intentic/base/async";
import { type ComputedRef, onBeforeUnmount, onMounted, type Ref, ref, type ShallowRef, watch } from "vue";
import type { LocalBrowserHost, LocalBrowserPlace } from "../../app/environments/localHost";
import { afterPaint } from "../../lib/afterPaint";
import { useCovered } from "./coverOf";

// THE RECTANGLE THE WEB PAGE IS LAID OVER: said to the app as this page's layout moves, and taken back while something of
// this page's needs the room. A menu or a dialog over the page puts the page's own picture in its place first, so what the
// reader sees does not change under it.

// Past this the menu matters more than what is behind it.
const PICTURE_MS = 300;

/** Where `element` is drawn on this page, as the app lays a webview over it. */
export const placeOf = (element: HTMLElement): LocalBrowserPlace => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height, viewport: window.innerWidth };
};

const same = (one: LocalBrowserPlace | undefined, other: LocalBrowserPlace | undefined): boolean =>
    one?.x === other?.x && one?.y === other?.y && one?.width === other?.width && one?.height === other?.height && one?.viewport === other?.viewport;

// One that will not draw is left out: the menu is still to be seen.
const draws = (image: HTMLImageElement): Promise<boolean> =>
    image.decode().then(
        () => true,
        () => false,
    );

export interface PageStage {
    /** The page's picture, while it stands in for the page. */
    readonly still: Readonly<Ref<string | undefined>>;
}

export const usePageStage = (
    host: Pick<LocalBrowserHost, `place` | `picture`>,
    stage: Readonly<ShallowRef<HTMLElement | null>>,
    /** Whether there is a page to lay there; a new tab and the history are this page's own. */
    wanted: ComputedRef<boolean>,
    /** The page is on screen where it was not. */
    laid: () => void,
): PageStage => {
    const still = ref<string>();
    const covered = useCovered(stage);
    let said: LocalBrowserPlace | undefined;
    // The state asked for last: a picture that comes after the menu has gone is dropped.
    let turn = 0;

    const say = async (place: LocalBrowserPlace | undefined): Promise<void> => {
        if (!same(said, place)) {
            const back = said === undefined;
            said = place;
            await host.place(place);
            if (back) {
                laid();
            }
        }
    };
    const drop = (): void => {
        if (still.value !== undefined) {
            URL.revokeObjectURL(still.value);
            still.value = undefined;
        }
    };
    const stillness = async (own: number): Promise<void> => {
        const picture = await within(host.picture(), PICTURE_MS, undefined);
        if (own !== turn) {
            return;
        }
        if (picture !== undefined) {
            const url = URL.createObjectURL(picture);
            const image = new Image();
            image.src = url;
            if (await draws(image)) {
                drop();
                still.value = url;
                await afterPaint();
            } else {
                URL.revokeObjectURL(url);
            }
        }
        if (own === turn) {
            await say(undefined);
        }
    };
    const settle = async (): Promise<void> => {
        turn += 1;
        const own = turn;
        const element = stage.value;
        if (!wanted.value || element === null) {
            await say(undefined);
            drop();
        } else if (covered.value) {
            await (said === undefined ? undefined : stillness(own));
        } else {
            await say(placeOf(element));
            // The page is back over its picture before the picture goes.
            await afterPaint();
            if (own === turn) {
                drop();
            }
        }
    };
    const soon = (): void => void settle().catch((error: unknown) => console.warn(`browser: the page could not be placed`, error));
    // Moved without a word: only a page that is on screen follows, a still one waits for its menu to go.
    const moved = (): void => {
        if (wanted.value && !covered.value) {
            soon();
        }
    };

    watch([wanted, covered], soon, { flush: `post` });
    const sizes = new ResizeObserver(moved);
    onMounted(() => {
        if (stage.value !== null) {
            sizes.observe(stage.value);
        }
        window.addEventListener(`resize`, moved);
        soon();
    });
    onBeforeUnmount(() => {
        turn += 1;
        sizes.disconnect();
        window.removeEventListener(`resize`, moved);
        void say(undefined);
        drop();
    });
    return { still };
};
