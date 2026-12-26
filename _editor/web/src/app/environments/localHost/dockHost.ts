import type { LocalBrowserListed } from "./localBrowserHost";

/* THE DOCK OF INTENTIC OS'S SCREEN, AS THE APP KEEPS IT (2026-12-26, its src-tauri/src/dock.rs): the views and apps of what
   the reader put there, along the bottom of the screen, which is the dock's as long as something is in it. The app has a
   window for it with a page of its own (local/dock/Dock.vue). */

/** Something in it. Sandboxes are the one kind so far. */
export interface DockResource {
    readonly kind: `sandbox`;
    readonly id: string;
}

/** A page of a sandbox's. */
export interface DockView {
    /** Its path below the sandbox. */
    readonly page: string;
    readonly label: string;
    /** A glyph of the kit's by its name. */
    readonly icon?: string;
}

/** An app on a sandbox. */
export interface DockApp {
    readonly key: string;
    readonly name: string;
    readonly color: string;
    /** Its picture, as a `data:` URL. */
    readonly image?: string;
    readonly running?: boolean;
    /** Where it opens for whoever sits here: on this screen, in a tab, or in one that has to ask for the sandbox's desktop. */
    readonly opens: `screen` | `tab` | `desktop`;
}

/** A resource with all it has. */
export interface DockShown extends Omit<LocalBrowserListed, `apps`> {
    readonly resource: DockResource;
    /** Something of it is open in Intentic Browser, or is what the screen shows. */
    readonly open: boolean;
    readonly front: boolean;
    /** None for one whose page has not said yet. */
    readonly views: readonly DockView[];
    readonly apps: readonly DockApp[];
}

export interface DockState {
    /** How much of the bottom of its window is the strip it stands on; over that the window is seen through. */
    readonly strip: number;
    readonly resources: readonly DockShown[];
}

/** A sandbox carried over it under a pointer another window has, `x` pixels along the screen. */
export interface DockOver {
    readonly id: string;
    readonly name: string;
    readonly image?: string | null;
    readonly x: number;
}

export type DockPress =
    | { readonly do: `open` | `remove`; readonly resource: DockResource }
    | { readonly do: `view`; readonly resource: DockResource; readonly page: string }
    | { readonly do: `app`; readonly resource: DockResource; readonly key: string }
    | { readonly do: `move`; readonly resource: DockResource; readonly to: number }
    /** Where what is carried over it would go. */
    | { readonly do: `slot`; readonly to: number };

export interface DockHost {
    state(): Promise<DockState>;
    onState(listener: (state: DockState) => void): () => void;
    onOver(listener: (over: DockOver | undefined) => void): () => void;
    /** The pointer came to its window, `x` along it, or went, which the page itself hears of as one more move. */
    onPointer(listener: (x: number | undefined) => void): () => void;
    /** It is on screen, so whatever stands over it can make room. */
    drawn(): Promise<void>;
    /** The pointer is this page's up to `height` from the bottom, and the keyboard too where it `holds` it. */
    reach(height: number, holds: boolean): Promise<void>;
    press(press: DockPress): Promise<void>;
}
