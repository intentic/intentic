import { computed, type ComputedRef, onScopeDispose, type Ref, ref, shallowRef, watch } from "vue";
import type { LocalBrowserBeside, LocalBrowserState } from "../../../app/environments/localHost";
import { hasRoomFor, inFront } from "../split/splitLayout";
import { isInFront, isKept, type OpenThing } from "./openThings";

/* WHERE WHAT A PANEL OVER THE PAGE LISTS CAN GO, for the + (OpenPanel.vue) and the history (history/HistoryPanel.vue) alike: in
   a tab, or beside what is in front, which is shown on the page itself before it is pressed. */

export interface Place {
    readonly columns: number;
    readonly at: number;
}

export interface OpenerOptions {
    readonly state: () => LocalBrowserState | undefined;
    /** As wide as the page is. */
    readonly bar: () => HTMLElement | null | undefined;
    readonly isOpen: Ref<boolean>;
    /** Under the pointer, or where the arrows are. */
    readonly picked: () => OpenThing | undefined;
    readonly open: (thing: OpenThing, beside: LocalBrowserBeside | undefined) => void;
    /** The thing that would come beside what is in front if it were pressed now. */
    readonly aim: (thing: OpenThing | undefined) => void;
}

export interface Opener {
    /** What is in front is a new tab, which it takes the place of. */
    readonly kept: ComputedRef<boolean>;
    readonly besideFront: ComputedRef<Place | undefined>;
    readonly besideOf: (thing: OpenThing | undefined) => Place | undefined;
    readonly choose: (thing: OpenThing | undefined, wanted: boolean) => void;
    /** Shift is held: a press opens it beside. */
    readonly isShift: Readonly<Ref<boolean>>;
    /** The pointer is on a row's end. */
    readonly isOnEnd: Ref<boolean>;
    readonly aimed: Readonly<Ref<OpenThing | undefined>>;
}

/* WHERE IT WOULD STAND, shown on the page itself: asked for by resting on a row's end, or holding Shift. A pointer on its way
   past asks nothing, and one going down the ends of the rows has it stay. */
const COMES_MS = 140;
const GOES_MS = 90;

export const useOpener = ({ state, bar, isOpen, picked, open, aim }: OpenerOptions): Opener => {
    const width = ref(0);
    const front = computed(() => state()?.tabs.find((tab) => tab.id === state()?.active));
    const shown = computed(() => inFront(state()?.tabs ?? [], state()?.active));
    const kept = computed(() => isKept(front.value));
    const room = computed(() => front.value !== undefined && !kept.value && hasRoomFor(shown.value.length + 1, width.value));
    const besideFront = computed(() => {
        const at = shown.value.findIndex((tab) => tab.id === state()?.active);
        return room.value ? { columns: shown.value.length + 1, at: at + 1 } : undefined;
    });
    const besideOf = (thing: OpenThing | undefined): Place | undefined => {
        const { opens } = thing ?? {};
        // A tab of another window is gone to where it is.
        const isHere = opens?.kind !== `tab` || state()?.tabs.some((tab) => tab.id === opens.id) === true;
        return opens === undefined || !isHere || isInFront(opens, shown.value) ? undefined : besideFront.value;
    };
    const choose = (thing: OpenThing | undefined, wanted: boolean): void => {
        if (thing === undefined) {
            return;
        }
        const by = front.value?.id;
        isOpen.value = false;
        open(thing, wanted && by !== undefined && besideOf(thing) !== undefined ? { by, side: `right` } : undefined);
    };

    // Shift says so before the press does. Asked of the window: the key may go down while nothing in the panel is pressed.
    const isShift = ref(false);
    const onShift = (event: KeyboardEvent): void => {
        if (event.key === `Shift`) {
            isShift.value = event.type === `keydown`;
        }
    };
    let quiet = (): void => {};
    const listen = (): void => {
        const heard = new AbortController();
        quiet = () => heard.abort();
        window.addEventListener(`keydown`, onShift, { capture: true, signal: heard.signal });
        window.addEventListener(`keyup`, onShift, { capture: true, signal: heard.signal });
    };

    const isOnEnd = ref(false);
    const meant = computed(() => {
        const thing = isOpen.value && (isOnEnd.value || isShift.value) ? picked() : undefined;
        return besideOf(thing) === undefined ? undefined : thing;
    });
    const aimed = shallowRef<OpenThing>();
    let resting: ReturnType<typeof setTimeout> | undefined;
    watch(meant, (now) => {
        clearTimeout(resting);
        if (now !== undefined && aimed.value !== undefined) {
            aimed.value = now;
        } else {
            resting = setTimeout(() => (aimed.value = now), now === undefined ? GOES_MS : COMES_MS);
        }
    });
    watch(aimed, aim);

    watch(isOpen, (now) => {
        quiet();
        if (now) {
            width.value = bar()?.clientWidth ?? 0;
            listen();
            return;
        }
        [isShift.value, isOnEnd.value] = [false, false];
        clearTimeout(resting);
        aimed.value = undefined;
    });
    // What it hangs over is another now: it was asked for there.
    watch(
        () => state()?.active,
        () => (isOpen.value = false),
    );
    onScopeDispose(() => {
        quiet();
        clearTimeout(resting);
    });

    return { kept, besideFront, besideOf, choose, isShift, isOnEnd, aimed };
};
