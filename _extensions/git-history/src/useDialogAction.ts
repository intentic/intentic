import { operationKey } from "@intentic/extension-api";
import { computed, type MaybeRefOrGetter, onScopeDispose, ref, shallowRef, toValue } from "vue";
import { host } from "./host.js";
import { errorMessage } from "./useAsyncAction.js";

// ONE CONFIRM DIALOG WHOSE ACTION TAKES A WHILE, AND WHOSE ANSWER BELONGS TO THE DIALOG IT WAS PRESSED IN. The history
// tab has one dialog box for every commit action (cherry-pick, rebase, reset...), aimed at whichever action was opened
// last. An action pressed there and left running, its dialog cancelled and another opened, used to land its answer in
// whatever the box held by then: a success closed the new dialog, a refusal was printed under the wrong commit. So the
// press remembers its own dialog: its answer closes or annotates that one only, and once that dialog is gone the answer
// is said on the tab's own line (`outcome`) instead.
//
// The action is a run of the editor's operations ledger (`api.operations`), one per repository: it outlives the tab, so
// a tab reopened on the repository finds it going and offers no second one, and an answer that lands with no tab open
// reaches the reader as a receipt and waits on the next tab's line.

// One action at a time per repository: they all move HEAD or the history under it.
const ACTION = operationKey<void>()((repo: string) => `action/${encodeURIComponent(repo)}`);

/** How a pressed action is named: `what` for the run and its receipt, `failed` for a failure that says nothing itself. */
export interface ActionWords {
    readonly what: string;
    readonly failed: string;
}

export function useDialogAction<D extends object>(repo: MaybeRefOrGetter<string>) {
    const action = host().operations.use(() => ACTION(toValue(repo)));
    // The dialog open now; replaced whole, so the one a press was made in can be told apart from one opened since.
    const pending = shallowRef<D | undefined>(undefined);
    // The open dialog's own refusal line.
    const error = ref<string | undefined>(undefined);

    const open = (dialog: D): void => {
        error.value = undefined;
        pending.value = dialog;
    };
    const close = (): void => {
        pending.value = undefined;
        error.value = undefined;
    };
    // A dialog goes with its tab: an action pressed there and answering after has no dialog of its own left to close or
    // annotate, so it stays on the run for the next tab's line.
    onScopeDispose(close);

    /**
     * Runs the open dialog's action. `act` answers with a refusal to say (a conflict), or undefined once it is done, and
     * throws for a failure, said as its message or `words.failed`.
     */
    const run = async (act: (dialog: D) => Promise<string | undefined>, words: ActionWords): Promise<void> => {
        const dialog = pending.value;
        if (dialog === undefined || action.busy.value) {
            return;
        }
        error.value = undefined;
        const started = await action.start({
            what: words.what,
            failed: (caught) => ({ title: errorMessage(caught, words.failed) }),
            task: async () => {
                const refusal = await act(dialog);
                if (refusal !== undefined) {
                    throw new Error(refusal);
                }
            },
        });
        if (started.kind === `refused`) {
            return;
        }
        if (pending.value !== dialog) {
            // Its dialog is gone: a refusal stays on the run, for the tab's line; another dialog opened since stays as the
            // reader left it.
            return;
        }
        if (started.run.state === `done`) {
            pending.value = undefined;
            return;
        }
        // Kept open with the refusal under it, as a conflict asks the reader to read before trying again; the line under
        // the dialog says it, so the tab's line does not as well.
        error.value = started.run.failure?.title;
        action.dismiss();
    };

    return {
        pending,
        acting: action.busy,
        error,
        // An answer whose dialog is no longer open, for the tab's line, until the next press.
        outcome: computed(() => (action.run.value?.state === `failed` ? action.failure.value?.title : undefined)),
        open,
        close,
        run,
    };
}
