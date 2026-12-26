import type { Component, InjectionKey } from "vue";
import type { LocalBrowserListed } from "../../../app/environments/localHost";

export interface SystemDockProps {
    /** How much of the bottom of the screen the dock has, which is none while nothing is in it. */
    readonly room: number;
}

/** What a new tab hands on of a sandbox's tile. */
export interface SystemDock {
    /** One is in the reader's hand, and nothing here is under the pointer. */
    readonly isCarrying: boolean;
    lift(event: PointerEvent, box: LocalBrowserListed): void;
    openMenu(event: MouseEvent, box: LocalBrowserListed): void;
}

/* WHERE THE SCREEN HAS A DOCK, on Intentic OS, a sandbox can be carried there from a new tab. The browser knows no operating
   system: whoever starts it there hands the part in (browserWindow.ts), as for the end of the strip (strip/systemEnd.ts). It
   says `ask` with what the app is to do, and `go` with a page of the editor's to open. */
export const SYSTEM_DOCK: InjectionKey<Component<SystemDockProps>> = Symbol(`system-dock`);
