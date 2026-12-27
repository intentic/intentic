// So many at a time, in the order they asked: a copy's streams, its items being packed, the kinds placed one by one.
export interface Slots {
    readonly run: <T>(task: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
}

export const slots = (size: number): Slots => {
    let free = size;
    const waiting: (() => void)[] = [];
    const next = (): void => {
        const turn = waiting.shift();
        if (turn === undefined) {
            free += 1;
        } else {
            turn();
        }
    };
    return {
        run: async (task, signal) => {
            if (free > 0) {
                free -= 1;
            } else {
                await new Promise<void>((resolve) => waiting.push(resolve));
            }
            try {
                signal?.throwIfAborted();
                return await task();
            } finally {
                next();
            }
        },
    };
};
