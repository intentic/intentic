// The longest a Node timer can be set for; anything due later is set again from there.
const TIMER_MAX_MS = 2 ** 31 - 1;

/**
 * The one timer a queue here keeps, set by `arm` for whatever falls due soonest by itself (`dueAt`); none at all while
 * nothing does, or before `start`. The timer before is cleared once `dueAt` answered, not before it was asked: two arms at
 * once would else leave a timer nothing clears.
 */
export const dueTimer = (dueAt: () => Promise<number | undefined>, fire: () => void, now: () => number) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started = false;
    return {
        arm: async (): Promise<void> => {
            const at = started ? await dueAt() : undefined;
            clearTimeout(timer);
            timer = at === undefined || !started ? undefined : setTimeout(fire, Math.min(TIMER_MAX_MS, Math.max(0, at - now())));
            timer?.unref();
        },
        start: (): void => {
            started = true;
        },
        stop: (): void => {
            started = false;
            clearTimeout(timer);
        },
    };
};
