// A PRESS THAT TAKES THE PAGE ON WITHOUT LOADING ANOTHER (2026-12-31, the owner, of YouTube Music's logo: "does not give any
// feedback that a redirect is being done"). Most sites that are apps take the press for themselves, fetch what comes next for
// half a second or two, and put it in place of what was there. Nothing loads, so no engine says a word of it, and until it is
// there the press looks lost. The app is told of the time between.
//
// That a site has taken a press is seen here. That what came of it is there, the engine says: Chromium ties each press to what
// it had painted (`interaction-contentful-paint`), and to an address that changed with it (`soft-navigation`). An engine that
// says neither (WebKit) is left as it is: a sign that nobody takes away is worse than none.

const DONE = [`soft-navigation`, `interaction-contentful-paint`] as const;

/** What is there sooner needs no sign. Any longer and the press would seem to have done nothing. */
const SOON_MS = 80;
/** What never came: longer for what says it is a link to somewhere than for what only calls itself one. */
const LINK_MS = 10_000;
const NAMED_MS = 3000;
/** The engine counts a press from its start, in coarser steps than its events. */
const COARSE_MS = 10;
/** Longer ago, what went down is no part of this press: one made by something else than a hand has only its end. */
const PRESS_MS = 2000;

/** What takes a press for itself, of which the innermost has it. */
const TAKES = `a[href], area[href], button, input, select, textarea, ${[`link`, `button`, `menuitem`, `tab`, `option`, `checkbox`, `switch`]
    .map((role) => `[role=${role}]`)
    .join(`, `)}`;

const isElement = (one: EventTarget): one is HTMLElement => one instanceof HTMLElement;

/** How long what `event` pressed may take to come, where it is one that leads on in the page. Whether the page has taken the
 *  press is another question. */
export const leadsOn = (event: MouseEvent, here = location.href): number | undefined => {
    if (!event.isTrusted || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return undefined;
    }
    const link = event
        .composedPath()
        .filter(isElement)
        .find((one) => one.matches(TAKES));
    // One that opens something here says so.
    if (link === undefined || link.hasAttribute(`aria-haspopup`) || link.hasAttribute(`aria-expanded`)) {
        return undefined;
    }
    const role = link.getAttribute(`role`);
    if (!(link instanceof HTMLAnchorElement || link instanceof HTMLAreaElement)) {
        return role === `link` ? NAMED_MS : undefined;
    }
    const isBeside = (link.target !== `` && link.target !== `_self`) || link.hasAttribute(`download`);
    // To a place in this same page, or to nowhere (`#`), as what only looks like a link is written.
    const isHere = link.href.includes(`#`) && link.href.split(`#`)[0] === here.split(`#`)[0];
    const isLink = role === null || role === `link` || role === `menuitem`;
    return isLink && !isBeside && !isHere && /^https?:$/u.test(link.protocol) ? LINK_MS : undefined;
};

export class Moves {
    readonly #say: (on: boolean) => void;
    #pressed = 0;
    #isSaid = false;
    #soon: ReturnType<typeof setTimeout> | undefined;
    #late: ReturnType<typeof setTimeout> | undefined;
    #hears: PerformanceObserver | undefined;
    // The same ones each time, so that a document begun anew is not listened to twice over.
    readonly #press = ({ timeStamp }: Event): void => void (this.#pressed = timeStamp);
    readonly #click = (event: MouseEvent): void => this.#clicked(event);
    readonly #leaves = (): void => this.#over();

    constructor(say: (on: boolean) => void) {
        this.#say = say;
    }

    listen(): void {
        const known = `PerformanceObserver` in globalThis ? PerformanceObserver.supportedEntryTypes : [];
        if (!DONE.every((type) => known.includes(type))) {
            return;
        }
        // Nothing the page does with a press keeps it from here.
        for (const begins of [`pointerdown`, `keydown`]) {
            addEventListener(begins, this.#press, { capture: true, passive: true });
        }
        addEventListener(`click`, this.#click, { capture: true, passive: true });
        addEventListener(`pagehide`, this.#leaves);
    }

    #clicked(event: MouseEvent): void {
        const within = leadsOn(event);
        if (within === undefined) {
            return;
        }
        const isWhole = event.timeStamp - this.#pressed < PRESS_MS;
        const from = (isWhole ? this.#pressed : event.timeStamp) - COARSE_MS;
        const isLink = within === LINK_MS;
        // Once everybody has had it. A link nobody took is followed by the engine, which says so itself.
        setTimeout(() => (event.defaultPrevented || !isLink) && this.#begins(from, within));
    }

    #begins(from: number, within: number): void {
        this.#over();
        this.#hears = new PerformanceObserver((list) => {
            if (list.getEntries().some(({ startTime }) => startTime >= from)) {
                this.#over();
            }
        });
        for (const type of DONE) {
            this.#hears.observe({ type, buffered: true });
        }
        this.#soon = setTimeout(() => {
            this.#isSaid = true;
            this.#say(true);
        }, SOON_MS);
        this.#late = setTimeout(() => this.#over(), within);
    }

    #over(): void {
        clearTimeout(this.#soon);
        clearTimeout(this.#late);
        this.#hears?.disconnect();
        this.#hears = undefined;
        if (this.#isSaid) {
            this.#isSaid = false;
            this.#say(false);
        }
    }
}
