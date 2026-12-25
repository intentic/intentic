// Enough of IndexedDB for a suite whose module keeps one plain key-value store: databases by name, stores by name, get,
// put and delete inside a transaction that completes once its requests have answered. `refuses` is a value the browser
// under test cannot store, thrown the way a real one throws it, out of `put`.

type Listener = () => void;

const listening = () => {
    const listeners = new Map<string, Listener[]>();
    return {
        add: (type: string, listener: Listener): void => void listeners.set(type, [...(listeners.get(type) ?? []), listener]),
        tell: (type: string): void => {
            for (const listener of listeners.get(type) ?? []) {
                listener();
            }
        },
    };
};

export const fakeIndexedDb = (refuses: (value: unknown) => boolean = () => false) => {
    const databases = new Map<string, Map<string, Map<string, unknown>>>();
    const transactionOn = (stores: Map<string, Map<string, unknown>>) => {
        const events = listening();
        let waiting = 0;
        let ended = false;
        const settle = (): void =>
            queueMicrotask(() => {
                if (waiting === 0 && !ended) {
                    ended = true;
                    events.tell(`complete`);
                }
            });
        const request = <T>(result: T) => {
            const answers = listening();
            waiting += 1;
            queueMicrotask(() => {
                answers.tell(`success`);
                waiting -= 1;
                settle();
            });
            return { result, addEventListener: answers.add };
        };
        return {
            error: null,
            addEventListener: events.add,
            objectStore: (name: string) => {
                const entries = stores.get(name) ?? new Map<string, unknown>();
                return {
                    get: (key: string) => request(entries.get(key)),
                    put: (value: unknown, key: string) => {
                        if (refuses(value)) {
                            ended = true;
                            queueMicrotask(() => events.tell(`abort`));
                            throw new DOMException(`could not be cloned`, `DataCloneError`);
                        }
                        entries.set(key, value);
                        return request(key);
                    },
                    delete: (key: string) => request(entries.delete(key)),
                };
            },
        };
    };
    return {
        databases,
        indexedDB: {
            open: (name: string) => {
                const events = listening();
                const isNew = !databases.has(name);
                const stores = databases.get(name) ?? new Map<string, Map<string, unknown>>();
                databases.set(name, stores);
                const opened: { result: object; onupgradeneeded?: Listener; onsuccess?: Listener; addEventListener: typeof events.add } = {
                    result: {
                        createObjectStore: (store: string) => void stores.set(store, new Map()),
                        transaction: () => transactionOn(stores),
                        close: () => undefined,
                    },
                    addEventListener: events.add,
                };
                queueMicrotask(() => {
                    if (isNew) {
                        opened.onupgradeneeded?.();
                    }
                    opened.onsuccess?.();
                });
                return opened;
            },
        },
    };
};
