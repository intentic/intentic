import { onScopeDispose, ref, type Ref, watch } from "vue";

// How long the page waits for what stands over its rows, once it has read the rows themselves. Past it, it draws with
// what has answered: a computer asleep can keep the programs' list for seconds, and the rows are what was come for.
const HOLD_MS = 1_000;

/**
 * Whether the page is drawn yet: at once where everything it stands on is known (every visit but the first, whose reads
 * are kept), else when `settled` says it is, or HOLD_MS after `read`. True from then on: a read that starts over later
 * takes nothing back.
 */
export const useStanding = (read: Ref<boolean>, settled: Ref<boolean>): Ref<boolean> => {
    const standing = ref(false);
    let budget: ReturnType<typeof setTimeout> | undefined;
    watch(
        [read, settled],
        ([rows, whole]) => {
            if (standing.value || !rows) {
                return;
            }
            if (whole) {
                standing.value = true;
                return;
            }
            budget ??= setTimeout(() => (standing.value = true), HOLD_MS);
        },
        { immediate: true },
    );
    onScopeDispose(() => clearTimeout(budget));
    return standing;
};
