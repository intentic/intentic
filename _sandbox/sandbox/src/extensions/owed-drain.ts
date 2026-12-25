import type { Services } from "../composition.js";

// What keeps trying a journal of owed things until nothing is owed: the replies a channel's gateway has not taken
// (listener/listener-outbox.ts), the fires an extension's backend has not (backend/extension-fires.ts).

// One per daemon, found by its automations store, as the automation dispatchers keep theirs: a restart test's second
// daemon on the same history starts with none of the first's.
interface Drainer {
    running: Promise<void> | undefined;
    again: boolean;
    timer: ReturnType<typeof setTimeout> | undefined;
}

// One look at what is owed: tries what is due and answers when the next falls due, if anything is still owed.
export type OwedPass = (now: number) => Promise<number | undefined>;

/**
 * Runs a pass now and again whenever one falls due, one at a time: a kick during a pass runs one more after it. Answers
 * once this pass (and any it was asked for meanwhile) is done; never rejects, a pass that failed is logged as `failed` and
 * tried again after `retryMs`.
 */
export const owedDrain = (failed: string, retryMs: number) => {
    const drainers = new WeakMap<object, Drainer>();
    const drain = (daemon: Pick<Services, "automations" | "logger">, pass: OwedPass): Promise<void> => {
        const drainer = drainers.get(daemon.automations) ?? { running: undefined, again: false, timer: undefined };
        drainers.set(daemon.automations, drainer);
        if (drainer.running !== undefined) {
            drainer.again = true;
            return drainer.running;
        }
        clearTimeout(drainer.timer);
        drainer.timer = undefined;
        const run = async (): Promise<void> => {
            let due: number | undefined;
            do {
                drainer.again = false;
                due = await pass(Date.now()).catch((error: Error) => {
                    daemon.logger.warn({ err: error }, failed);
                    return Date.now() + retryMs;
                });
            } while (drainer.again);
            drainer.running = undefined;
            if (due !== undefined) {
                drainer.timer = setTimeout(() => void drain(daemon, pass), Math.max(0, due - Date.now()));
                drainer.timer.unref();
            }
        };
        drainer.running = run();
        return drainer.running;
    };
    return drain;
};
