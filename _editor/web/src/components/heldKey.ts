import { onScopeDispose } from "vue";

// A key drawn on the screen, pressed as a keyboard's is: on the way up, so a swipe along its row types nothing, and over
// and over while it is held, where it repeats.

// How long a key is held before it repeats, and how fast it then goes (ms).
const HOLD_MS = 350;
const REPEAT_MS = 70;

/**
 * How such a key is drawn: 44px high, for a thumb at the screen's foot, lit while it is armed for the next press. `width`
 * is the row's own, since how many keys are in sight is each row's question.
 */
export const heldKeyLook = (width: string, armed = false): string =>
    `inline-flex h-11 shrink-0 select-none items-center justify-center rounded-md border text-xs font-medium active:bg-overlay ${width} ${
        armed ? `border-primary-500/60 bg-primary-500/16 text-accent` : `border-line bg-canvas text-content`
    }`;

export const heldKey = <Key extends { readonly repeats?: true }>(type: (key: Key) => void) => {
    let repeating: ReturnType<typeof setTimeout> | undefined;
    // A hold already typed it: the click that ends it is not one more.
    let held = false;
    const release = (): void => {
        clearTimeout(repeating);
        repeating = undefined;
    };
    onScopeDispose(release);
    return {
        hold: (key: Key): void => {
            release();
            held = false;
            if (key.repeats === undefined) {
                return;
            }
            const again = (): void => {
                held = true;
                type(key);
                // allow(product-polling): a held key repeats as a keyboard's does, and stops when the finger lifts or the row goes
                repeating = setTimeout(again, REPEAT_MS);
            };
            repeating = setTimeout(again, HOLD_MS);
        },
        press: (key: Key): void => {
            release();
            if (!held) {
                type(key);
            }
            held = false;
        },
        release,
    };
};
