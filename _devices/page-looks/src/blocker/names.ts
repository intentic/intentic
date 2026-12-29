import { isName } from "./slots.js";

// WHAT A PAGE CALLS ITS ELEMENTS, read as they come. A page writes the same few `class`es on thousands of them, and to have
// one in hand costs more than all that is asked of it: so each `class` is read once as it is written, and those on most
// elements are left out by the very question for the elements, which the engine answers without handing any over.

/** What is known of a `class`, as it is written whole. */
interface Written {
    /** Whether it names a place for adverts. */
    readonly isPlace: boolean;
    /** The kind of element it was last on, and on how many of that kind since. */
    on: string;
    times: number;
}

/** The most of them kept. A page that makes up a new one for every element has them read anew past that, and told once. */
const WRITTEN_MOST = 20_000;
/** On how many elements one is before it is left out by the question, which is made anew for it. */
const OFTEN = 64;
/** The most left out: each is looked for on every element there is. */
const LEFT_OUT_MOST = 24;

export class Names {
    private readonly written = new Map<string, Written>();
    private readonly classes = new Set<string>();
    private readonly ids = new Set<string>();
    private fresh: { classes: string[]; ids: string[] } = { classes: [], ids: [] };
    /** Of the kinds of elements with nothing new to them, each as a selector, the longest known first. */
    private readonly leftOut: string[] = [];
    private question = `[class],[id]`;

    /** `isTold`: whether the names are asked for (`fresh`), or only what they say of an element. */
    constructor(private readonly isTold: boolean) {}

    /** Whether there are names nobody was told of. */
    get hasFresh(): boolean {
        return this.fresh.classes.length + this.fresh.ids.length > 0;
    }

    /** The names nobody was told of, each told once. */
    take(): { readonly classes: readonly string[]; readonly ids: readonly string[] } {
        const { fresh } = this;
        this.fresh = { classes: [], ids: [] };
        return fresh;
    }

    /** The elements in `from` that may have a name not read yet, or one of a place for adverts. */
    in(from: Element): NodeListOf<Element> {
        return from.querySelectorAll(this.question);
    }

    /** Reads what `one` is called, and answers whether that is a place for adverts (`isNamed`). */
    read(one: Element): boolean {
        const { localName } = one;
        const id = one.getAttribute(`id`);
        const name = one.getAttribute(`class`);
        const isPlace = name !== null && name !== `` && this.readClass(name, localName);
        if (id === null || id === ``) {
            return isPlace || (localName.includes(`-`) && isName(localName));
        }
        if (this.isTold && !this.ids.has(id)) {
            this.ids.add(id);
            this.fresh.ids.push(id);
        }
        return isPlace || isName(id) || (localName.includes(`-`) && isName(localName));
    }

    private readClass(name: string, on: string): boolean {
        const before = this.written.get(name);
        if (before === undefined) {
            return this.readNew(name, on);
        }
        if (before.on !== on) {
            before.on = on;
            before.times = 0;
        }
        before.times += 1;
        if (before.times === OFTEN && !before.isPlace && !on.includes(`-`)) {
            this.leaveOut(`${CSS.escape(on)}[class="${CSS.escape(name)}"]`);
        }
        return before.isPlace;
    }

    private readNew(name: string, on: string): boolean {
        if (this.isTold) {
            for (const one of name.split(/[\t\n\f\r ]+/)) {
                if (one !== `` && !this.classes.has(one)) {
                    this.classes.add(one);
                    this.fresh.classes.push(one);
                }
            }
        }
        if (this.written.size >= WRITTEN_MOST) {
            this.written.clear();
        }
        const isPlace = isName(name);
        this.written.set(name, { isPlace, on, times: 1 });
        return isPlace;
    }

    private leaveOut(kind: string): void {
        this.leftOut.push(kind);
        if (this.leftOut.length > LEFT_OUT_MOST) {
            this.leftOut.shift();
        }
        this.question = `[class]:not(${this.leftOut.join(`,`)}),[id]`;
    }
}
