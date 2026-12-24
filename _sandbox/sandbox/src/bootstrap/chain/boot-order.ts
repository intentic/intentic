// Which boot steps may overlap (boot-chain.ts), and what happens to the rest when one of them stops the boot.

export interface OrderedStep {
    readonly key: string;
    // The steps above this one it waits for, and through them whatever those wait for: a step the daemon skips is over only
    // once its own waits are. Absent waits for every step above it, so a step added without a word about order runs where it
    // stands in the list.
    readonly after?: readonly string[];
}

// Checked before anything runs: a name that is no step above would otherwise wait for nothing.
const requireStepsAbove = (steps: readonly OrderedStep[]): void => {
    const above = new Set<string>();
    for (const { key, after = [] } of steps) {
        const missing = after.find((name) => !above.has(name));
        if (missing !== undefined) {
            throw new Error(`boot step '${key}' waits for '${missing}', which is not a step above it`);
        }
        above.add(key);
    }
};

/**
 * Runs every step once the steps it waits for are over, whether they went well or not. One that rejects stops the boot:
 * no step starts after it, the ones under way finish, and its error is thrown.
 */
export const runInOrder = async <Step extends OrderedStep>(steps: readonly Step[], run: (step: Step) => Promise<void>): Promise<void> => {
    requireStepsAbove(steps);
    const over = new Map<string, Promise<void>>();
    let stopped: { readonly error: unknown } | undefined;
    const inTurn = async (step: Step, waits: readonly (Promise<void> | undefined)[]): Promise<void> => {
        await Promise.all(waits);
        if (stopped !== undefined) {
            return;
        }
        try {
            await run(step);
        } catch (error) {
            stopped ??= { error };
        }
    };
    for (const step of steps) {
        over.set(step.key, inTurn(step, step.after === undefined ? [...over.values()] : step.after.map((key) => over.get(key))));
    }
    await Promise.all(over.values());
    if (stopped !== undefined) {
        throw stopped.error;
    }
};
