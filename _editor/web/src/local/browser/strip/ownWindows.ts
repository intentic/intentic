import { onBeforeUnmount, onMounted, readonly, type Ref, shallowRef } from "vue";
import type { LocalBrowserCarry, LocalBrowserDocking, LocalBrowserHost, LocalBrowserPointer, LocalBrowserThing } from "../../../app/environments/localHost";
import type { Point, StripCarrier } from "../../../features/browsers/strip/stripCarry";

/* TABS AND SANDBOXES IN WINDOWS OF THEIR OWN, as this strip has its hand in it: what a drag off it tells the app, whose
   window follows the pointer, and what the app tells of a window dragged back over it. */

const pointer = ({ x, y }: Point): LocalBrowserPointer => ({ x, y, viewport: window.innerWidth });

/** Where the bar of a window of its own is free of buttons (LocalBrowser.vue): let go of there, the window is taken hold of
 *  again where the pointer already is. */
const FREE_FROM = 132;

/**
 * What carries a thing of the strip off it: `thingOf` its id, and `placeOf` where on the whole strip a place of its run is.
 * The steps go one after another, and of the moves that come while one is away only the newest does: a pointer says more of
 * them in a second than a window can be moved in.
 */
export const stripCarrier = (
    carry: (step: LocalBrowserCarry) => Promise<void>,
    thingOf: (id: string) => LocalBrowserThing,
    placeOf: (id: string, to: number) => number,
): StripCarrier => {
    let carried = ``;
    const steps: LocalBrowserCarry[] = [];
    let sending = false;
    const send = async (): Promise<void> => {
        if (sending) {
            return;
        }
        sending = true;
        for (let step = steps.shift(); step !== undefined; step = steps.shift()) {
            const { do: verb } = step;
            // oxlint-disable-next-line no-await-in-loop -- one after another is the point
            await carry(step).catch((error: unknown) => console.warn(`browser: ${verb} was not taken`, error));
        }
        sending = false;
    };
    const say = (step: LocalBrowserCarry): void => {
        if (step.do === `move` && steps.at(-1)?.do === `move`) {
            steps.pop();
        }
        steps.push(step);
        void send();
    };
    return {
        lift: (id, at, grip) => {
            carried = id;
            say({ do: `lift`, thing: thingOf(id), at: pointer(at), grip: [Math.max(grip.x, FREE_FROM), grip.y] });
        },
        move: (at, over) => say({ do: `move`, at: pointer(at), over }),
        drop: (landed) => say(landed?.to === undefined ? { do: `drop` } : { do: `drop`, to: placeOf(carried, landed.to) }),
        cancel: () => say({ do: `cancel` }),
    };
};

/** A window on its way back over this strip, `x` its pointer in this page's pixels. */
export interface Docking {
    readonly thing: LocalBrowserThing;
    readonly x: number;
}

/** The window held over the strip now, if any, and `dropped` with the one let go there. */
export const useDocking = (host: LocalBrowserHost, dropped: (docking: Docking) => void): Readonly<Ref<Docking | undefined>> => {
    const held = shallowRef<Docking>();
    const hear = ({ thing, x, viewport, now }: LocalBrowserDocking): void => {
        const docking = { thing, x: (x * window.innerWidth) / viewport };
        if (now === `dropped`) {
            dropped(docking);
        }
        held.value = now === `over` ? docking : undefined;
    };
    let stop: (() => void) | undefined;
    onMounted(() => (stop = host.onDocking(hear)));
    onBeforeUnmount(() => stop?.());
    return readonly(held);
};
