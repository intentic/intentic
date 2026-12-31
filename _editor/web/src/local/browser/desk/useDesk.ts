import { computed, inject, type InjectionKey, nextTick, provide, type Ref, ref, type ShallowRef, shallowRef, watch } from "vue";
import type { LocalBrowserAct, LocalBrowserHost, LocalBrowserRoom, LocalBrowserState } from "../../../app/environments/localHost";
import { openSystemSettings } from "../../../app/environments/osScreen";
import { isWritingHere } from "../bar/barKeys";
import { desktopOf } from "../localTabs";
import type { DeskThing } from "./deskThings";
import type { RoomFrame } from "./roomFrame";

/* INTENTIC OS IS AN OS TO WRITE OR TALK TO (2026-12-31). Its desktop is where that is done: the assistant in the middle of the
   picture, what the person opens in one row under it. Super+Space has the two over whatever is in front (RoomOver.vue).
   THE KEYBOARD IS THE ASSISTANT'S THERE, and the address bar's only while there is none to write to: what is typed at a desktop is
   asked, Enter never does anything else, and what is typed that is the name of a thing lights that up (deskThings.ts).
   Its page is the app's to have and to keep (its browser/room.rs). This says where it goes, and who has the keyboard. */

/** What the desktop and the plate over a page share, and tell the browser round them. */
export interface Desk {
    readonly room: Readonly<Ref<LocalBrowserRoom | undefined>>;
    /** Where the assistant is laid, held by whichever of the two is there. */
    readonly frame: ShallowRef<RoomFrame | undefined>;
    /** The row under it, the same way. */
    readonly row: ShallowRef<DeskRowHandle | undefined>;
    readonly does: (what: Extract<LocalBrowserAct, { do: `room` }>[`does`]) => void;
    /** Opens `thing`; `isNamed` where its name is what is written to the assistant, which was meant for this and goes. */
    readonly open: (thing: DeskThing, options: { readonly isNamed: boolean; readonly newTab?: boolean }) => void;
    /** A page of the editor's, in a tab. */
    readonly go: (path: string) => void;
    /** All else there is to open: the +. */
    readonly more: () => void;
}

/** The row, as the keyboard comes to it. */
export interface DeskRowHandle {
    focus(): void;
}

const DESK: InjectionKey<Desk> = Symbol(`desk`);
/** None where nothing of Intentic OS's is drawn. */
export const useDeskHere = (): Desk | undefined => inject(DESK, undefined);

export interface DeskHands {
    readonly act: (asked: LocalBrowserAct) => void;
    readonly go: (url: string, newTab: boolean) => void;
    readonly more: () => void;
    /** The row with the address in it. */
    readonly bar: () => HTMLElement | null | undefined;
}

export const provideDesk = (host: Pick<LocalBrowserHost, `focusPage` | `openPasswords`>, state: () => LocalBrowserState | undefined, hands: DeskHands) => {
    const room = computed(() => state()?.room);
    const isDesk = computed(() => desktopOf(state()) !== undefined);
    const isLaid = computed(() => room.value?.laid === true);
    const isOver = ref(false);
    const frame = shallowRef<RoomFrame>();
    const row = shallowRef<DeskRowHandle>();
    const does: Desk[`does`] = (what) => hands.act({ do: `room`, does: what });

    /* THE KEYBOARD. */
    // Words in the address are for the web, and whoever opened the + writes in that; an address nobody began has nobody in it.
    const isBusy = (): boolean => {
        const { activeElement } = document;
        const isBareAddress = activeElement instanceof HTMLInputElement && activeElement.value === `` && hands.bar()?.contains(activeElement) === true;
        return isWritingHere() && !isBareAddress;
    };
    watch(isLaid, (on) => on && !isBusy() && does(`comes`));

    // Put away, the assistant has the keyboard until it is gone, and only then can the page under it have that.
    let isReturning = false;
    const giveBack = (): void => {
        if (isReturning && (!isLaid.value || isDesk.value)) {
            isReturning = false;
            if (!isDesk.value && !isWritingHere()) {
                void host.focusPage();
            }
        }
    };
    watch(isLaid, giveBack);
    const leave = (): void => {
        if (isOver.value) {
            isOver.value = false;
            isReturning = true;
            void nextTick(giveBack);
        }
    };
    watch(() => state()?.active, leave);

    const open: Desk[`open`] = ({ opens }, { isNamed, newTab = false }) => {
        if (isNamed) {
            does(`took`);
        }
        const isOverPage = isOver.value;
        leave();
        switch (opens.kind) {
            case `settings`:
                openSystemSettings();
                break;
            case `passwords`:
                void host.openPasswords(`kept`);
                break;
            case `page`:
                hands.act({ do: `sandbox`, path: opens.path });
                break;
            case `site`:
                hands.go(opens.url, newTab || isOverPage);
                break;
            case `tab`:
                hands.act({ do: `select`, id: opens.id });
                break;
        }
    };
    const desk: Desk = {
        room,
        frame,
        row,
        does,
        open,
        go: (path) => {
            leave();
            hands.act({ do: `sandbox`, path });
        },
        more: () => {
            leave();
            hands.more();
        },
    };
    provide(DESK, desk);

    return {
        ...desk,
        isOver,
        leave,
        /** Whether the assistant is on its way to the desktop with all it has, and has the keyboard once it is there. */
        isAwaited: () => isDesk.value && room.value?.is === `there`,
        /** What the app asks for as its keys are pressed. */
        shows: {
            room: () => {
                if (isDesk.value) {
                    does(`keys`);
                } else if (isOver.value) {
                    leave();
                } else {
                    isOver.value = true;
                }
            },
            row: () => row.value?.focus(),
            roomAway: leave,
        },
    } as const;
};
