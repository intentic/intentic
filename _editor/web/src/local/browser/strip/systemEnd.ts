import type { Component, InjectionKey } from "vue";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";

/** What the strip gives the part that ends it where it is the bar of a whole screen. */
export interface SystemEndProps {
    readonly roster: LocalBrowserRoster | undefined;
    /** This computer is what the screen shows, and no tab is. */
    readonly computer: boolean;
    /** What opens under one of the system's signs (localBrowserHost.ts `systemPanel`). */
    readonly panel: Component | undefined;
}

/* WHERE THE STRIP IS THE BAR OF A WHOLE SCREEN, on Intentic OS, the system's own signs stand at its right end. The browser
   knows no operating system: whoever starts it there hands the part in (browserWindow.ts, shell/os/ComputerScreen.vue), and
   with none handed in the strip is a window's own. It says `go` with a page of the editor's to open, and `leaveComputer`
   for the tab that was in front. */
export const SYSTEM_END: InjectionKey<Component<SystemEndProps>> = Symbol(`system-end`);
