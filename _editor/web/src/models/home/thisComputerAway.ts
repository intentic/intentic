import { computed, ref, watch } from "vue";
import { desktopVersion, openDesktopLink, openThisComputer } from "../../app/environments/desktop";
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
//
// THE PAGE BESIDE THE LIT TILE IS NOT THE SANDBOX'S MEANWHILE (2026-12-21). The app swaps This computer in only once its
// page says its first screen is drawn (windows.rs `when_drawn`), which on the first press after a launch is a page built
// from nothing: seconds, up to the app's 8 s. All that time the sandbox's Agents stood beside This computer lit, and the
// owner read them as This computer's. The shell now covers everything beside the rail while the reader is away
// (shell/ThisComputerHold.vue): saying This computer is on its way while this page is still the one on screen, bare once
// it has been out of sight, since a page back on screen is on its way somewhere else. While This computer is on its way, a
// press on the cover is a press on nothing, and a route landing that no press of the reader's made (a guard, a watcher)
// leaves it standing; a press or a key anywhere else is the reader staying, which the app is told, so This computer is
// not drawn over them seconds later when its first screen comes (the app's `window?do=stay`).

// The app's open follows the swap by a script told after it, in the same turn (windows.rs): this long covers it.
const BACK_GRACE_MS = 250;
// The app draws This computer at most 8 s after the press, drawn or not (windows.rs `FIRST_SCREEN_WAIT`). A page still on
// screen well past that was never swapped out (the app could not open its window, and said so in a dialog of its own),
// so it stops waiting: its own view comes back rather than a cover nobody lifts.
const STRANDED_MS = 12_000;

// allow(module-state): whether this page sent the reader to This computer and they are not back yet
const away = ref(false);
// allow(module-state): whether this page has been out of sight since that press: This computer was drawn in its place
const swapped = ref(false);
// allow(module-state): the app's opens of this page under way (`whileAppOpens`)
const opening = ref(0);

/** The reader is on This computer, gone there from this page: its tile on the unrolled rail is the lit one. */
export const onThisComputer = computed(() => away.value);

/** This computer was pressed here and the app has not drawn it yet: this page is still the one on screen. */
export const leavingForThisComputer = computed(() => away.value && !swapped.value);

/** The app is taking this page somewhere (a sandbox picked on This computer): the rail's change is not this page's press. */
export const appOpening = computed(() => opening.value > 0);

// allow(module-state): the wait for the app to swap This computer in, after which this page stops waiting
let stranded: ReturnType<typeof setTimeout> | undefined;

const back = (): void => {
    clearTimeout(stranded);
    away.value = false;
    swapped.value = false;
};

// The app told the reader stayed on this face while This computer was held back for its first screen (the app's windows.rs
// `when_drawn`), so it is not drawn over them when its screen comes. An app from before the verb drops the link, and draws
// it then as it always did.
const tellDesktopStayed = (): void => {
    if (desktopVersion() !== undefined) {
        openDesktopLink(`intentic://window?do=stay`);
    }
};

// The keys that are no press of their own: a modifier going down, and a key held past its first press (Alt+0's 0).
const MODIFIERS = new Set([`Alt`, `AltGraph`, `Control`, `Meta`, `Shift`]);

// Whether the reader's press or key is them going on here. On the way to This computer, a press on its cover and a key
// that is only a modifier or a key held down are not; anything else is, and the app hears it before This computer is
// drawn over them. Back is back either way.
const pressedHere = (event: Event): void => {
    if (leavingForThisComputer.value) {
        const onCover = event.target instanceof Element && event.target.closest(`[data-this-computer-hold]`) !== null;
        const noKey = event instanceof KeyboardEvent && (event.repeat || MODIFIERS.has(event.key));
        if (onCover || noKey) {
            return;
        }
        tellDesktopStayed();
    }
    back();
};

// allow(module-state): whether this page listens for the reader's presses and keys, from its first way to This computer
let listening = false;

/**
 * This computer, from this page's rail or its Alt+0, wearing the rail this page has. `open` asks the app for it
 * (desktop.ts `openThisComputer`, its folder unless the caller names Agents); a test hands its own.
 */
export const goToThisComputer = (rail: `unrolled` | `folded`, open: (rail: `unrolled` | `folded`) => void = openThisComputer): void => {
    if (!listening) {
        listening = true;
        // Capture, so the press that leaves for This computer the next time (its pointerdown, Alt+0's keydown) clears
        // before it sets.
        window.addEventListener(`pointerdown`, pressedHere, { capture: true });
        window.addEventListener(`keydown`, pressedHere, { capture: true });
    }
    away.value = true;
    swapped.value = false;
    clearTimeout(stranded);
    stranded = setTimeout(() => {
        if (leavingForThisComputer.value && onScreen.value) {
            back();
        }
    }, STRANDED_MS);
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
    router.afterEach(() => {
        if (!leavingForThisComputer.value) {
            back();
        }
    });
});

// allow(module-state): the wait, once this page is on screen again, for an open of the app's to follow
let grace: ReturnType<typeof setTimeout> | undefined;
watch(onScreen, (seen) => {
    clearTimeout(grace);
    if (!seen && away.value) {
        clearTimeout(stranded);
        swapped.value = true;
    }
    if (seen && away.value) {
        grace = setTimeout(() => {
            if (opening.value === 0) {
                back();
            }
        }, BACK_GRACE_MS);
    }
});
