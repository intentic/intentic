import type { Ref } from "vue";
import { embedded } from "../../app/environments/nativeApp";
import { pageOf } from "../../lib/routes/links";
import { useRouteTurn } from "./routeTurn";
import { phoneWayOf } from "./turnMoves";

// A PHONE'S SCREENS LIE ON EACH OTHER (2026-12-31). A screen opened slides over the one it was opened from, which moves aside
// under it, and going back uncovers it the same way, so where a press led and what a way back returns to are both seen
// rather than remembered. What only changes on a screen (a part of it picked) gives way in place, as on a desktop.
//
// `page` is the box every screen is drawn in (ShellMobile.vue), so the two move as wholes. Not while a finger moves it
// (edgeBack.ts draws that way back itself). Inside the Android app a page's own steps do, and the way from one page to
// another is the app's: its dock and its sheets open them (_editor/android-app shell/Shell.kt).

/** Turns the screens of the phone's shell, for as long as it is mounted. */
export const usePhoneTurn = (page: Readonly<Ref<HTMLElement | undefined>>): void => {
    const inApp = embedded();
    useRouteTurn((to, from, popped) => {
        const el = page.value;
        const way = el === undefined || el.style.transform !== `` ? undefined : phoneWayOf(to, from, popped);
        if (el === undefined || way === undefined || way === `page`) {
            return way === undefined ? undefined : { way, marks: false };
        }
        return inApp && pageOf(to) !== pageOf(from) ? undefined : { way, marks: false, parts: () => new Map([[`turn-page`, el]]) };
    });
};
