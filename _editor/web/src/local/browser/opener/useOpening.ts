import { type ComputedRef, readonly, type Ref, shallowRef } from "vue";
import type { LocalBrowserAct, LocalBrowserBeside, LocalBrowserTab } from "../../../app/environments/localHost";
import type { StripCarrier } from "../../../features/browsers/strip/stripCarry";
import type { Landing } from "../split/splitLayout";
import type { Carried } from "../split/useTabCarry";
import { actOf, isKept, type OpenFace, type OpenThing } from "./openThings";

export interface OpeningOptions {
    /** Answers once the app has done it, or would not. */
    readonly act: (asked: LocalBrowserAct) => Promise<void>;
    readonly front: ComputedRef<LocalBrowserTab | undefined>;
    /** What the stage shows under the pointer, a tab's or a thing's alike. */
    readonly carried: Ref<Carried | undefined>;
    readonly landing: () => Landing | undefined;
}

/** What the + offers, on its way to where it was asked to stand, which the stage shows until it does. */
export const useOpening = ({ act, front, carried, landing }: OpeningOptions) => {
    const aimed = shallowRef<OpenFace>();
    /** To a tab that is open already. A new tab that was only the way there goes. */
    const goTo = async (id: number): Promise<void> => {
        const left = front.value;
        await act({ do: `select`, id });
        if (left !== undefined && left.id !== id && left.split === undefined && isKept(left)) {
            await act({ do: `close`, id: left.id });
        }
    };
    const open = async (thing: OpenThing, beside: LocalBrowserBeside | undefined): Promise<void> => {
        if (beside === undefined && thing.opens.kind === `tab`) {
            await goTo(thing.opens.id);
            return;
        }
        aimed.value = beside === undefined ? undefined : thing.face;
        await act(actOf(thing.opens, front.value, beside));
        aimed.value = undefined;
    };
    const carrier: StripCarrier<OpenThing> = {
        over: ({ face, opens }, { x, y }) => (carried.value = { id: opens.kind === `tab` ? opens.id : undefined, face, x, y }),
        back: () => (carried.value = undefined),
        drop: (thing) => {
            const lands = landing();
            carried.value = undefined;
            if (lands !== undefined) {
                void open(thing, isKept(front.value) ? undefined : { by: lands.by, side: lands.side });
            }
        },
    };
    return {
        aimed: readonly(aimed) as Readonly<Ref<OpenFace | undefined>>,
        aim: (thing: OpenThing | undefined) => (aimed.value = thing?.face),
        open,
        goTo,
        carrier,
    };
};
