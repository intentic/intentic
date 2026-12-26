// A model somebody waits on without saying when: a microphone listening for its name. It is loaded as the wait begins and
// again whenever its process goes away (a crash, the box running out of memory), so the name is never what loads it.
//
// ON A LADDER, BECAUSE MEMORY IS WHAT TAKES IT AWAY. A process killed for its gigabyte is killed again if it comes straight
// back, and a model that could not be fetched is a gigabyte asked for again: each try waits twice as long as the last, and
// a model that stayed `SETTLED_MS` starts the ladder over.

const FIRST_WAIT_MS = 1000;
const LONGEST_WAIT_MS = 5 * 60_000;
const SETTLED_MS = 60_000;

export interface KeptModel {
    /** Loads the model; refuses when it cannot be. */
    readonly load: () => Promise<void>;
    /** Told whenever what is in memory may have moved. */
    readonly subscribe: (listener: () => void) => () => void;
    readonly loaded: () => boolean;
    readonly now?: () => number;
}

/** Keeps the model in memory until the answer is called. */
export const keepLoaded = ({ load, subscribe, loaded, now = Date.now }: KeptModel): (() => void) => {
    let over = false;
    let loading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let waitMs = FIRST_WAIT_MS;
    let loadedAt: number | undefined;
    const attempt = async (): Promise<void> => {
        loading = true;
        try {
            await load();
            loadedAt = now();
        } catch {
            // the caller's `load` says why in its own log; here it is only tried again.
            loadedAt = undefined;
        } finally {
            loading = false;
            look();
        }
    };
    const look = (): void => {
        if (over || loading || timer !== undefined || loaded()) {
            return;
        }
        if (loadedAt !== undefined && now() - loadedAt >= SETTLED_MS) {
            waitMs = FIRST_WAIT_MS;
        }
        timer = setTimeout(() => {
            timer = undefined;
            if (!over && !loaded()) {
                void attempt();
            }
        }, waitMs);
        timer.unref?.();
        waitMs = Math.min(2 * waitMs, LONGEST_WAIT_MS);
    };
    const unsubscribe = subscribe(look);
    void attempt();
    return () => {
        over = true;
        clearTimeout(timer);
        unsubscribe();
    };
};
