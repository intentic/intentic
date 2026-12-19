import { HOLDOUTS_ENV } from "./experiments.js";

// Runs `body` with the experiments measured as a developer's INTENTIC_EXPERIMENT_HOLDOUTS names them (experiments.ts):
// `name=share` pairs, `*` for every experiment the list does not name. The engine's own shares apply otherwise, so a
// suite about one experiment says `*=0,<name>=0.5` to hold the rest out of its comparison. A promise is awaited first.
export const withHoldouts = <T>(holdouts: string, body: () => T): T => {
    const before = process.env[HOLDOUTS_ENV];
    process.env[HOLDOUTS_ENV] = holdouts;
    const restore = (): void => {
        if (before === undefined) {
            delete process.env[HOLDOUTS_ENV];
        } else {
            process.env[HOLDOUTS_ENV] = before;
        }
    };
    let result: T;
    try {
        result = body();
    } catch (error) {
        restore();
        throw error;
    }
    if (result instanceof Promise) {
        return result.finally(restore) as T;
    }
    restore();
    return result;
};
