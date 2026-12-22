import { sandboxShallowRef } from "@intentic/extension-api";
import { scopeKey, type ViewScope } from "../../app/workspaceScope";

// THE MOMENT AFTER A COMMIT. The files leave the list and the box empties as one is recorded, which reads the same as
// losing them: nothing on screen used to say the press had worked. The press says so in its own place for a moment
// (CommitPress.vue), wherever the commit was made: by this window, or by the sandbox on a queued press.

// Long enough to be read, and for a hand still tapping Commit to stop before the Push that takes the place is there.
const SAID_MS = 2_000;

interface Said {
    readonly copy: string;
}
const said = sandboxShallowRef<Said | undefined>(() => undefined);

/** A commit was recorded in `view`. */
export const noteCommitted = (view: ViewScope): void => {
    const now: Said = { copy: scopeKey(view) };
    said.value = now;
    setTimeout(() => {
        if (said.value === now) {
            said.value = undefined;
        }
    }, SAID_MS);
};

/** Whether one was, a moment ago. Reactive. */
export const justCommittedIn = (view: ViewScope): boolean => said.value?.copy === scopeKey(view);
