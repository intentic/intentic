import { type Field, Typed } from "./fields.js";
import { foundAt, placeOf } from "./places.js";

// HOW A PAGE STANDS: how far it was read and what was typed in it, said to the app as it changes, so a tab can be let go of,
// and the app can stop at any moment, and the page still comes back as it was left. What it comes back with is there before
// anything of the page's own runs.

export interface Stood {
    readonly scroll: readonly [number, number];
    /** The parts of the page that scroll by themselves. */
    readonly parts: readonly { readonly at: string; readonly scroll: readonly [number, number] }[];
    readonly fields: readonly Field[];
}

/** What a page that was let go of is given back as it begins (the app's browser/stands.rs). */
export interface Came {
    /** The page it is of. */
    readonly page: string;
    /** What the page kept for this tab alone (`sessionStorage`), in the order it had. */
    readonly storage: readonly (readonly [string, string])[];
    readonly stood?: Stood | null;
}

export interface Stands {
    readonly say: `stands`;
    readonly page: string;
    readonly stood: Stood;
    /** Something was typed here and not sent. */
    readonly unsent: boolean;
}

const SAY_AFTER_MS = 400;
const PARTS = 8;
/** How long a page that comes back is given to grow to where it was left. */
const GROWS_MS = 10_000;
const LOOK_EVERY_MS = 120;

const without = (url: string): string => url.replace(/#.*$/, ``);
const originOf = (url: string): string | undefined => (URL.canParse(url) ? new URL(url).origin : undefined);
const isNear = (part: Element, [left, top]: readonly [number, number]): boolean =>
    Math.abs(part.scrollTop - top) < 2 && Math.abs(part.scrollLeft - left) < 2;
const isWeb = (): boolean => /^https?:$/.test(location.protocol);

export class Standing {
    private readonly typed = new Typed();
    private readonly parts = new Set<Element>();
    /** Where a part was taken to, which an engine may take to be a hair short of it. */
    private readonly takenTo = new WeakMap<Element, readonly [number, number]>();
    private said = ``;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private returning: ReturnType<typeof setInterval> | undefined;

    constructor(private readonly say: (word: Stands) => void) {}

    private readonly scrolled = (event: Event): void => {
        const { target } = event;
        if (target instanceof Element && target !== document.scrollingElement) {
            this.parts.add(target);
        }
        this.soon();
    };
    private readonly changed = (event: Event): void => {
        if (event.isTrusted) {
            this.typed.changed(event.composedPath()[0]);
            this.soon();
        }
    };
    private readonly entered = (event: Event): void => this.typed.entered(event.composedPath()[0]);
    private readonly sent = (event: Event): void => {
        // A page that sends it itself says no to the browser's own sending, and has it all the same.
        this.typed.sent(event.target);
        this.soon();
    };
    private readonly acted = (event: Event): void => {
        if (event.isTrusted) {
            this.stay();
        }
    };

    /** Again for a document that was written anew, which lets go of whoever listened to it; never twice over. */
    listen(): void {
        const quietly = { capture: true, passive: true } as const;
        addEventListener(`scroll`, this.scrolled, quietly);
        addEventListener(`input`, this.changed, quietly);
        addEventListener(`change`, this.changed, quietly);
        addEventListener(`focusin`, this.entered, quietly);
        addEventListener(`submit`, this.sent, quietly);
        addEventListener(`pagehide`, this.now);
        addEventListener(`pageshow`, this.back);
        for (const press of [`wheel`, `touchstart`, `pointerdown`, `keydown`]) {
            addEventListener(press, this.acted, quietly);
        }
    }

    /** Gone back to, a page the engine held on to stands as it did, which the app was told before of the page it came from. */
    private readonly back = ({ persisted }: PageTransitionEvent): void => {
        if (persisted) {
            this.said = ``;
            this.now();
        }
    };

    private soon(): void {
        clearTimeout(this.timer);
        this.timer = setTimeout(this.now, SAY_AFTER_MS);
    }

    /** Says how it stands, where that is new. */
    private readonly now = (): void => {
        // On its way to where it was, it stands where it will.
        if (!isWeb() || this.returning !== undefined) {
            return;
        }
        const { fields, isHeld } = this.typed.read();
        const parts = [...this.parts].flatMap((part) => {
            const at = part.isConnected && (part.scrollTop !== 0 || part.scrollLeft !== 0) ? placeOf(part) : undefined;
            return at === undefined ? [] : [{ at, scroll: this.scrollOf(part) }];
        });
        const word: Stands = {
            say: `stands`,
            page: location.href,
            stood: { scroll: this.scrollOf(document.scrollingElement ?? document.documentElement), parts: parts.slice(-PARTS), fields },
            unsent: isHeld || fields.length > 0,
        };
        const text = JSON.stringify(word);
        if (text !== this.said) {
            this.said = text;
            this.say(word);
        }
    };

    /** A document begins, as one that was let go of where there is anything to give it back. */
    begin(came: Came | undefined): void {
        if (!isWeb()) {
            return;
        }
        let stood: Stood = { scroll: [0, 0], parts: [], fields: [] };
        if (came !== undefined && originOf(came.page) === location.origin) {
            this.fill(came.storage);
            if (came.stood && without(came.page) === without(location.href)) {
                stood = came.stood;
                this.putBack(stood);
            }
        }
        // Said of every document, so that nothing of the one before it is taken for this one's.
        this.said = ``;
        this.say({ say: `stands`, page: location.href, stood, unsent: stood.fields.length > 0 });
    }

    private fill(storage: Came[`storage`]): void {
        try {
            if (sessionStorage.length === 0) {
                for (const [key, value] of storage) {
                    sessionStorage.setItem(key, value);
                }
            }
        } catch {
            // allow(silent-catch): a page that may keep nothing kept nothing.
        }
    }

    private putBack(stood: Stood): void {
        const until = Date.now() + GROWS_MS;
        let fields = stood.fields;
        const look = (): void => {
            if (document.readyState === `loading`) {
                return;
            }
            fields = fields.filter((field) => !this.typed.put(field));
            const there = [
                this.scrolledTo(document.scrollingElement ?? undefined, stood.scroll),
                ...stood.parts.map((part) => this.scrolledTo(foundAt(part.at), part.scroll)),
            ];
            const isRead = document.readyState === `complete`;
            if (Date.now() > until || (isRead && fields.length === 0 && there.every(Boolean))) {
                this.stay();
            }
        };
        // allow(product-polling): no event says that a page or a part of it can now be scrolled this far: pictures, fonts,
        // sheets and scripts all make it grow. It ends once it is there, when its reader acts, or after GROWS_MS.
        this.returning = setInterval(look, LOOK_EVERY_MS);
        document.addEventListener(`DOMContentLoaded`, look, { once: true });
    }

    /** Where a part is: where it was taken to while it stands there, or each time it comes back it would be a little higher. */
    private scrollOf(part: Element): readonly [number, number] {
        const taken = this.takenTo.get(part);
        const now = [Math.round(part.scrollLeft), Math.round(part.scrollTop)] as const;
        return taken !== undefined && isNear(part, taken) ? taken : now;
    }

    /** Takes a part to where it was, as far as it goes; whether it is there. */
    private scrolledTo(part: Element | undefined, [left, top]: readonly [number, number]): boolean {
        if (part === undefined) {
            return false;
        }
        if (part !== document.scrollingElement && (left !== 0 || top !== 0)) {
            this.parts.add(part);
        }
        // At once, whatever way the page would have it go.
        part.scrollTo({ left, top, behavior: `instant` });
        this.takenTo.set(part, [left, top]);
        return isNear(part, [left, top]);
    }

    /** It is where it was, or its reader has taken over. */
    private stay(): void {
        if (this.returning !== undefined) {
            clearInterval(this.returning);
            this.returning = undefined;
            this.soon();
        }
    }
}
