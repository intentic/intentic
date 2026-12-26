import { hasInjectionContext, inject, type InjectionKey, provide } from "vue";

// ONE READ FOR EVERY ROW OF A PAGE. A row that reads what every other row reads (the services, the roles, the sandbox's
// clock) sets up a query observer of its own for each: seven of them a row, most of what a page of sixty automations took
// to open on a phone (2.8s in one go). So the page does the read once and its rows take that one. The same call anywhere
// else, or in a component the page does not hold, does its own read, as before.
export interface SharedRead<A extends readonly unknown[], T> {
    /** Reads it for this component's descendants, and answers it to the component itself. Called in setup. */
    readonly share: (...args: A) => T;
    /** The read an ancestor shares, else one of its own. */
    readonly use: (...args: A) => T;
}

export const sharedRead = <A extends readonly unknown[], T extends object>(name: string, read: (...args: A) => T): SharedRead<A, T> => {
    const key: InjectionKey<T> = Symbol(name);
    return {
        share: (...args) => {
            const value = read(...args);
            provide(key, value);
            return value;
        },
        use: (...args) => (hasInjectionContext() ? inject(key, undefined) : undefined) ?? read(...args),
    };
};
