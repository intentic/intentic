import { computed, type ComputedRef, onScopeDispose, readonly, ref, type Ref } from "vue";

// WHERE A SIGN-IN WINDOW'S START HAS GOT TO, off what its socket says. The picture is live before the site is: it opens
// on an empty tab, and showing that would end the wait on a blank page. So the daemon says when it has sent the browser
// to the site (`opening`) and when the site answered (`opened`), and the picture waits for the second.
//
// compat(daemon<1.469.0): one that says neither has its first picture shown as it comes.

/** What the wait is on: the browser, the site's page, or a connection that dropped under either. */
export type OpeningPhase = `browser` | `page` | `reconnect`;

// A site that has not answered this long after its empty tab painted is shown as it stands: a slow page can often be used,
// and one that never answers is better seen than waited on.
export const PAGE_PATIENCE_MS = 8_000;

export interface OpeningStage {
    readonly phase: Readonly<Ref<OpeningPhase>>;
    // The picture is of something worth seeing.
    readonly shown: ComputedRef<boolean>;
    // A window is being dialled, for the first time or again after a drop.
    readonly restart: (dropped: boolean) => void;
    // The browser is up: its picture is on its way.
    readonly started: () => void;
    readonly opening: () => void;
    readonly opened: () => void;
    readonly painted: () => void;
}

export const useOpeningStage = (): OpeningStage => {
    const phase = ref<OpeningPhase>(`browser`);
    const painting = ref(false);
    const awaited = ref(false);
    let patience: ReturnType<typeof setTimeout> | undefined;
    const settle = (): void => {
        clearTimeout(patience);
        patience = undefined;
        awaited.value = false;
    };
    onScopeDispose(settle);
    return {
        phase: readonly(phase),
        shown: computed(() => painting.value && !awaited.value),
        restart: (dropped) => {
            settle();
            painting.value = false;
            phase.value = dropped ? `reconnect` : `browser`;
        },
        started: () => {
            phase.value = `page`;
        },
        opening: () => {
            phase.value = `page`;
            awaited.value = true;
        },
        opened: settle,
        painted: () => {
            painting.value = true;
            if (awaited.value) {
                patience ??= setTimeout(settle, PAGE_PATIENCE_MS);
            }
        },
    };
};
