import { computed, type ComputedRef, onBeforeUnmount, ref } from "vue";
import { formatWait } from "./format";

// After too many attempts the platform names a wait; a wall holds its button until the wait is over and says how long
// is left, counting down.
export interface Cooldown {
    readonly blocked: ComputedRef<boolean>;
    // How long is left, worded; empty once the wait is over.
    readonly left: ComputedRef<string>;
    readonly hold: (seconds: number | undefined) => void;
}

const DEFAULT_WAIT_SECONDS = 60;

export const useCooldown = (): Cooldown => {
    const until = ref(0);
    const now = ref(Date.now());
    let tick: ReturnType<typeof setInterval> | undefined;
    onBeforeUnmount(() => clearInterval(tick));
    const blocked = computed(() => until.value > now.value);
    return {
        blocked,
        left: computed(() => (blocked.value ? formatWait((until.value - now.value) / 1000) : ``)),
        hold: (seconds) => {
            now.value = Date.now();
            until.value = now.value + (seconds ?? DEFAULT_WAIT_SECONDS) * 1000;
            clearInterval(tick);
            // allow(product-polling): a countdown the reader watches, one tick a second, cleared when the wait is over
            tick = setInterval(() => {
                now.value = Date.now();
                if (!blocked.value) {
                    clearInterval(tick);
                }
            }, 1000);
        },
    };
};
