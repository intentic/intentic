import { ref, shallowRef } from "vue";
import { errorMessage } from "./useAsyncAction.js";

// ONE CONFIRM DIALOG WHOSE ACTION TAKES A WHILE, AND WHOSE ANSWER BELONGS TO THE DIALOG IT WAS PRESSED IN. The history
// tab has one dialog box for every commit action (cherry-pick, rebase, reset...), aimed at whichever action was opened
// last. An action pressed there and left running, its dialog cancelled and another opened, used to land its answer in
// whatever the box held by then: a success closed the new dialog, a refusal was printed under the wrong commit. So the
// press remembers its own dialog: its answer closes or annotates that one only, and once that dialog is gone the answer
// is said on the tab's own line (`outcome`) instead.

export function useDialogAction<D extends object>() {
    // The dialog open now; replaced whole, so the one a press was made in can be told apart from one opened since.
    const pending = shallowRef<D | undefined>(undefined);
    const acting = ref(false);
    // The open dialog's own refusal line.
    const error = ref<string | undefined>(undefined);
    // An answer whose dialog is no longer open, for the tab's line, until the next press.
    const outcome = ref<string | undefined>(undefined);

    const open = (dialog: D): void => {
        error.value = undefined;
        pending.value = dialog;
    };
    const close = (): void => {
        pending.value = undefined;
        error.value = undefined;
    };

    /**
     * Runs the open dialog's action. `act` answers with a refusal to say (a conflict), or undefined once it is done, and
     * throws for a failure, said as its message or `failMessage`.
     */
    const run = async (act: (dialog: D) => Promise<string | undefined>, failMessage: string): Promise<void> => {
        const dialog = pending.value;
        if (dialog === undefined || acting.value) {
            return;
        }
        acting.value = true;
        error.value = undefined;
        outcome.value = undefined;
        let refusal: string | undefined;
        try {
            refusal = await act(dialog);
        } catch (caught) {
            refusal = errorMessage(caught, failMessage);
        } finally {
            acting.value = false;
        }
        const own = pending.value === dialog;
        if (refusal === undefined) {
            // Done: its dialog closes if it is still the one open; another opened since stays as the reader left it.
            if (own) {
                pending.value = undefined;
            }
        } else if (own) {
            // Kept open with the refusal under it, as a conflict asks the reader to read before trying again.
            error.value = refusal;
        } else {
            outcome.value = refusal;
        }
    };

    return { pending, acting, error, outcome, open, close, run };
}
