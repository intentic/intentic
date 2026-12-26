import { onScopeDispose, shallowRef } from "vue";
import type { LocalBrowserAct, LocalBrowserListed } from "../../app/environments/localHost";
import { carryFrom, type PointAt } from "../../lib/pointerCarry";
import { TILE } from "./dockLayout";
import type { DockThing } from "./dockThings";

// A SANDBOX CARRIED TO INTENTIC OS'S DOCK from a page of the browser's. The dock is a window of its own under this page, so
// while the pointer is past the page's lower edge the app is told where, and the dock makes room for it there. While
// nothing is in it there is no dock: this page draws where it will stand (DockLanding.vue).

/** How far up from the bottom letting go puts it into a dock that is not there yet: the landing, and some more. */
const LANDING_PX = 130;

export interface CarriedBox {
    readonly thing: DockThing;
    /** Of its tile, whose middle the pointer has. */
    readonly left: number;
    readonly top: number;
    readonly isOver: boolean;
}

/** `room` is what the dock has of the screen. */
export const useDockCarry = (room: () => number, act: (asked: LocalBrowserAct) => void) => {
    const carried = shallowRef<CarriedBox>();
    let isTold = false;
    const tell = (sandbox: string | undefined, x: number): void => {
        if (sandbox !== undefined || isTold) {
            isTold = sandbox !== undefined;
            act({ do: `overDock`, x, ...(sandbox === undefined ? {} : { sandbox }) });
        }
    };
    const isOver = ({ y }: PointAt): boolean => y >= window.innerHeight - (room() === 0 ? LANDING_PX : 0);

    const lift = (event: PointerEvent, { id, name, image }: LocalBrowserListed): void => {
        const thing: DockThing = {
            kind: `logo`,
            key: id,
            label: name,
            image: image ?? null,
            press: { do: `open`, resource: { kind: `sandbox`, id } },
            open: false,
        };
        carryFrom(event, {
            move: ({ at }) => {
                carried.value = { thing, left: at.x - TILE / 2, top: at.y - TILE / 2, isOver: isOver(at) };
                if (room() !== 0) {
                    tell(isOver(at) ? id : undefined, at.x);
                }
            },
            end: (at) => {
                carried.value = undefined;
                if (at !== undefined && isOver(at)) {
                    // Where it was carried to is known to the app, which forgets it with this.
                    isTold = false;
                    act({ do: `dock`, sandbox: id, on: true });
                } else {
                    tell(undefined, 0);
                }
            },
        });
    };
    onScopeDispose(() => tell(undefined, 0));
    return { carried, lift };
};
