import { onScopeDispose, ref, watch } from "vue";

// THE SANDBOXES THIS WINDOW IS SETTING UP, by id, from the moment a row exists until its first check-in has been counted
// (features/setup/flow/useSetupRow.ts). Read by product analytics' sandbox gate (features/sandbox/analytics/analyticsGate.ts):
// the gate holds every event back while the open sandbox's own analytics switch is unread, and a sandbox being set up
// cannot be read (its daemon is not up yet), while it is also the open one as soon as it is in the list (useSandbox.ts
// `reconcileActive` picks a first sandbox by itself). So every setup milestone after the press was dropped: from
// 2026-10-13, when the gate landed, `sandbox_hosted_created` fired zero times and `sandbox_connected` about once a week,
// though machines were made and sandboxes connected every day (PostHog, 2026-11-23). Nobody has opened a sandbox still
// being set up, so nobody can have switched its analytics off: its switch is the default, which allows.
//
// THE SETUP HOLDS THE MARK, NOT THE PAGE (2026-12-16). The mark used to go with the page's scope, so closing the add
// dialog on a phone while the machine still booted put the gate back to waiting on settings nobody could read yet. A
// machine goes on booting whatever the reader opens next. So the page lets go of a mark only when the setup ends by its
// hand: its check-in counted, or the row given up (discarded, or left for another). A mark whose page closed first stays
// until its sandbox answers (`startSettingUpRelease`): from then on the gate reads the sandbox's own switch, as for any.

// allow(module-state): one window's own setups, shared by the setup row that marks them and the gate that reads them
const ids = ref<ReadonlySet<string>>(new Set());
// allow(module-state): of those, the ones a setup page still follows: only it can count the check-in, so only it lets go
const followed = ref<ReadonlySet<string>>(new Set());

const withId = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => (set.has(id) ? set : new Set([...set, id]));
const withoutId = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => (set.has(id) ? new Set([...set].filter((each) => each !== id)) : set);

/** A row this window is setting up now. */
export const markSettingUp = (sandboxId: string): void => {
    ids.value = withId(ids.value, sandboxId);
};

/** Set up (its check-in counted), or given up. */
export const doneSettingUp = (sandboxId: string): void => {
    ids.value = withoutId(ids.value, sandboxId);
    followed.value = withoutId(followed.value, sandboxId);
};

/** Whether this window is setting the sandbox up. Reactive. */
export const settingUp = (sandboxId: string): boolean => ids.value.has(sandboxId);

/**
 * Marks whichever row `current` names for as long as it names it, from the calling scope (the setup page's). A row it
 * stops naming is over; the scope ending is not, and leaves its row marked for `startSettingUpRelease`.
 */
export const followSettingUp = (current: () => string | undefined): void => {
    watch(
        current,
        (id, previous) => {
            if (previous !== undefined && previous !== id) {
                doneSettingUp(previous);
            }
            if (id !== undefined) {
                markSettingUp(id);
                followed.value = withId(followed.value, id);
            }
        },
        { immediate: true },
    );
    onScopeDispose(() => {
        const id = current();
        if (id !== undefined) {
            followed.value = withoutId(followed.value, id);
        }
    });
};

/**
 * The runner (shell/editorRunners.ts, every window's): a mark no page follows any more ends once its sandbox answers,
 * since its own analytics switch can be read from then on. `answers` is whether a sandbox's daemon answers this window.
 */
export const startSettingUpRelease = (answers: (sandboxId: string) => boolean): void => {
    watch(
        () => [...ids.value].filter((id) => !followed.value.has(id) && answers(id)),
        (answered) => {
            for (const id of answered) {
                doneSettingUp(id);
            }
        },
        { immediate: true },
    );
};
