import { computed, ref, watch } from "vue";
import { openThisComputer } from "../../app/environments/desktop";
import { onNavigation } from "../../workbench/navigation/navigation";
import { onScreen } from "../../workbench/window/onScreen";

// THIS COMPUTER STAYS LIT ON THE WORKSPACE'S RAIL WHILE THE READER IS THERE (2026-12-14). The desktop app shows one face at
// a time: a press on This computer swaps its window in and leaves this page out of sight as it stood, the sandbox it was on
// still lit. A press on a sandbox there brings this page back first and tells it where to go after (the app's windows.rs
// `show_workspace_over`), so for the frames between, the reader saw This computer's rail (This computer lit) turn into
// this one with the sandbox they had left lit, and only then the one they pressed: a highlight jumping twice for one
// press. Now this page lights This computer itself from its press until it is back: the swap shows the rail the reader
// pressed on, and the light moves once, to the sandbox pressed, as a press on that tile here moves it.
//
// Back means a route landing (the app's open of the sandbox pressed, or any other), a press or a key here, or, once this
// page is on screen again, a moment with no open of the app's under way: the tray brings the workspace back as it was.

// The app's open follows the swap by a script told after it, in the same turn (windows.rs): this long covers it.
const BACK_GRACE_MS = 250;

// allow(module-state): whether this page sent the reader to This computer and they are not back yet
const away = ref(false);
// allow(module-state): the app's opens of this page under way (`whileAppOpens`)
const opening = ref(0);

/** The reader is on This computer, gone there from this page: its tile on the unrolled rail is the lit one. */
export const onThisComputer = computed(() => away.value);

/** The app is taking this page somewhere (a sandbox picked on This computer): the rail's change is not this page's press. */
export const appOpening = computed(() => opening.value > 0);

const back = (): void => {
    away.value = false;
};

// allow(module-state): whether this page listens for the reader's presses and keys, from its first way to This computer
let listening = false;

/**
 * This computer, from this page's rail or its Alt+0, wearing the rail this page has. `open` asks the app for it
 * (desktop.ts `openThisComputer`); a test hands its own.
 */
export const goToThisComputer = (rail: `unrolled` | `folded`, open: (rail: `unrolled` | `folded`) => void = openThisComputer): void => {
    if (!listening) {
        listening = true;
        // Capture, so the press that leaves for This computer the next time (its pointerdown, Alt+0's keydown) clears
        // before it sets.
        window.addEventListener(`pointerdown`, back, { capture: true });
        window.addEventListener(`keydown`, back, { capture: true });
    }
    away.value = true;
    open(rail);
};

/** Runs the app's open of this page (desktop.ts `installDesktopOpener`), known as under way until it lands. */
export const whileAppOpens = async (go: () => Promise<void>): Promise<void> => {
    opening.value += 1;
    try {
        await go();
    } finally {
        opening.value -= 1;
    }
};

onNavigation((router) => {
    router.afterEach(back);
});

// allow(module-state): the wait, once this page is on screen again, for an open of the app's to follow
let grace: ReturnType<typeof setTimeout> | undefined;
watch(onScreen, (seen) => {
    clearTimeout(grace);
    if (seen && away.value) {
        grace = setTimeout(() => {
            if (opening.value === 0) {
                back();
            }
        }, BACK_GRACE_MS);
    }
});
