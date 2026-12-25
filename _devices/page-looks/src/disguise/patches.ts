// WHAT IS PUT IN THE PLACE OF THE BROWSER'S OWN, and how it is taken back. Each stands over the real one as a proxy, so it
// has its name, its errors and its text (`[native code]`), and anything it does not change goes through untouched. What it
// is made of is taken before the page has run: a page that lays its own over them later changes nothing here.

// oxlint-disable-next-line typescript/no-explicit-any -- a page's own globals, which have no types here
export type Any = any;
type Native = (...args: Any[]) => Any;

export const { apply } = Reflect;
const { defineProperty, getOwnPropertyDescriptor } = Object;

/** `name`'s prototype in this world: a page has some, a worker others, an older engine fewer. */
export const kindOf = (name: string): Any => (globalThis as Any)[name]?.prototype;

/** `owner`'s own function `name`, to be called later whatever the page has made of it. */
export const native = (owner: Any, name: string): ((self: unknown, ...args: unknown[]) => Any) | undefined => {
    const own: unknown = owner === undefined ? undefined : getOwnPropertyDescriptor(owner, name)?.value;
    return typeof own === `function` ? (self, ...args) => apply(own, self, args) : undefined;
};

export class Patches {
    private readonly before: (() => void)[] = [];

    /** `owner.name` is called through `made`, which is given the real one to call. */
    call(owner: Any, name: string, made: (real: Native, self: Any, args: Any[]) => unknown): void {
        const own = owner === undefined ? undefined : getOwnPropertyDescriptor(owner, name);
        if (typeof own?.value === `function` && own.configurable === true) {
            this.put(owner, name, own, { ...own, value: new Proxy(own.value, { apply: (real, self, args) => made(real, self, args) }) });
        }
    }

    /** `owner.name` reads as what `read` makes of the real answer. */
    read(owner: Any, name: string, read: (real: Any) => unknown): void {
        this.ask(owner, name, (real, self, args) => read(apply(real, self, args)));
    }

    /** `owner.name` is read through `made`, which is given the real way to read it. */
    ask(owner: Any, name: string, made: (real: Native, self: Any, args: Any[]) => unknown): void {
        const own = owner === undefined ? undefined : getOwnPropertyDescriptor(owner, name);
        if (own?.get !== undefined && own.configurable === true) {
            this.put(owner, name, own, { ...own, get: new Proxy(own.get, { apply: (real, self, args) => made(real, self, args) }) });
        }
    }

    /** `owner` has a `name`, as an engine that knows of it would. */
    add(owner: Any, name: string, get: () => unknown): void {
        if (owner !== undefined && !(name in owner)) {
            this.put(owner, name, undefined, { get, enumerable: true, configurable: true });
        }
    }

    undo(): void {
        for (const back of this.before.splice(0).toReversed()) {
            back();
        }
    }

    private put(owner: Any, name: string, was: PropertyDescriptor | undefined, is: PropertyDescriptor): void {
        defineProperty(owner, name, is);
        this.before.push(() => {
            if (was === undefined) {
                Reflect.deleteProperty(owner, name);
            } else {
                defineProperty(owner, name, was);
            }
        });
    }
}
