import type { RouteLocationRaw, Router } from "vue-router";

// BACK TO THE PANE ANOTHER ONE WAS OPENED OVER: the list under a conversation, the conversation under its Info, a
// computer's remote access under its screen. A step back when that pane is the entry right under this one, so history
// holds it once and the next Back leaves it; otherwise (a link straight in) it takes this entry's place. Until 2026-12-25
// the arrow always took the place, which left the list twice in a phone's history and its next Back pressed for nothing.
export const backTo = (router: Router, pane: RouteLocationRaw): void => {
    // In the Android app the entry under the one it opened is what the page showed before, perhaps in another tab, so the
    // app's own way of stepping back is asked, which answers whether there was a step (router/nativeHandoff.ts).
    const app = globalThis.window.intenticEmbed;
    if (router.options.history.state[`back`] !== router.resolve(pane).fullPath || app?.back() === false) {
        void router.replace(pane);
    } else if (app === undefined) {
        router.back();
    }
};
