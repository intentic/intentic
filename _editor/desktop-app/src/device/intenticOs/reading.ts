import { reactive, type Ref } from "vue";

// HOW EACH OF INTENTIC OS'S SETTINGS IS READ (settings.ts, pointer.ts, clock.ts, screen/): into a ref of its own, by name,
// only the newest read of each writing, since an answer from before a change would put the old setting back on screen.

const reads = new Map<string, number>();

/** The settings ic answered there is none of here (the screens on the server edition), by the name they are read under:
 *  apart from those it has not answered for yet, which their refs cannot say. */
export const absent = reactive(new Set<string>());

/** Read one setting into `into`. A read that failed keeps what was last known, and says why in `error`. */
export const readInto = async <T>(
    name: string,
    ask: () => Promise<T | null>,
    into: Ref<T | undefined>,
    error?: Ref<string | undefined>,
): Promise<void> => {
    const read = (reads.get(name) ?? 0) + 1;
    reads.set(name, read);
    try {
        const answer = await ask();
        if (reads.get(name) !== read) {
            return;
        }
        into.value = answer ?? undefined;
        if (answer === null) {
            absent.add(name);
        } else {
            absent.delete(name);
        }
    } catch (failure) {
        console.error(`[system settings] the ${name} could not be read:`, failure);
        if (error !== undefined && reads.get(name) === read && into.value === undefined) {
            error.value = String(failure);
        }
    }
};
