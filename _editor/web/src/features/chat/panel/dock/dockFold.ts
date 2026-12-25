import { computed, reactive } from "vue";

// THE READER'S OWN FOLDS OF THE DOCK'S LINES, for this window's life: switching tabs and back keeps one as they left it.
const chosen = reactive(new Map<string, boolean>());

/**
 * One line's fold, as ChatDockRow draws it. `key` names what the line is about, so what the next turn leaves starts as
 * `openAtFirst` has it again.
 */
export const useDockFold = (key: () => string, openAtFirst: () => boolean) => {
    const open = computed(() => chosen.get(key()) ?? openAtFirst());
    return {
        open,
        fold: computed(() => (open.value ? `open` : `closed`)),
        toggle: (): void => void chosen.set(key(), !open.value),
    };
};
