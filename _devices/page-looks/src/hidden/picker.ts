import type { Gone } from "./hidden.js";
import { nameOf } from "./naming.js";

// THE PERSON POINTS AT WHAT IS TO GO: whatever is under the pointer is framed, and a press takes it. A pane over the whole page
// takes the pointer meanwhile, so no link is followed, no menu opens, and a frame of another site, which would keep the
// pointer to itself, is a thing like any other.

export interface Taken extends Gone {
    /** In the place of the last one: the same thing with what is around it. */
    readonly instead: boolean;
}

interface Point {
    readonly x: number;
    readonly y: number;
}

/** What is as large as what is in it is one thing with that. */
const SLACK = 3;
/** Of the page in sight. More of it than this is the page, unless it stands over one. */
const PAGE = 0.85;
/** A sheet over at least this much of it is what kept the page from scrolling. */
const OVER = 0.4;
const PRESSES = [`pointerdown`, `pointerup`, `mousedown`, `mouseup`, `auxclick`, `dblclick`, `contextmenu`] as const;
const PANE = `all:initial;position:fixed;inset:0;width:auto;height:auto;margin:0;padding:0;border:0;background:transparent;z-index:2147483647;cursor:crosshair`;
const FRAME = `all:initial;position:fixed;box-sizing:border-box;border:2px solid #2f6feb;background:rgb(47 111 235 / 18%);border-radius:3px;pointer-events:none`;

const swallow = (event: Event): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
};
const shareOf = ({ width, height }: DOMRect): { readonly wide: number; readonly tall: number } => ({
    wide: width / innerWidth,
    tall: height / innerHeight,
});
const isOver = (one: Element): boolean => /^(?:fixed|absolute|sticky)$/.test(getComputedStyle(one).position);
const isPage = (one: Element): boolean => {
    const { wide, tall } = shareOf(one.getBoundingClientRect());
    return one === document.documentElement || one === document.body || (wide > PAGE && tall > PAGE && !isOver(one));
};
const isAsLarge = (one: DOMRect, other: DOMRect): boolean =>
    Math.abs(one.width - other.width) <= SLACK && Math.abs(one.height - other.height) <= SLACK;

/** The thing `one` is of, with every box around it that is no larger. */
const wholeOf = (one: Element): Element => {
    // A part of a drawing is no thing of the page's.
    let whole = one.closest(`:not(svg *)`) ?? one;
    for (let around = whole.parentElement; around !== null && !isPage(around); around = around.parentElement) {
        if (!isAsLarge(around.getBoundingClientRect(), whole.getBoundingClientRect())) {
            break;
        }
        whole = around;
    }
    return whole;
};

const stops = (one: Element): boolean => {
    const { wide, tall } = shareOf(one.getBoundingClientRect());
    const isShut = [document.documentElement, document.body].some((part) => part !== null && getComputedStyle(part).overflowY === `hidden`);
    return isShut && wide * tall > OVER && isOver(one);
};

export class Picker {
    private pane: HTMLElement | undefined;
    private frame: HTMLElement | undefined;
    private picked: Element | undefined;
    private last: Element | undefined;
    private at: Point | undefined;

    constructor(
        private readonly take: (taken: Taken) => void,
        /** The person had enough. */
        private readonly over: () => void,
    ) {}

    /** Heard before the page hears anything, or a page that keeps its presses to itself would keep them from here too. Called
     *  again it changes nothing. */
    listen(): void {
        for (const press of PRESSES) {
            addEventListener(press, this.pressed, true);
        }
        addEventListener(`click`, this.clicked, true);
        addEventListener(`pointermove`, this.moved, true);
        addEventListener(`keydown`, this.typed, true);
        addEventListener(`scroll`, this.scrolled, { capture: true, passive: true });
    }

    /** Begins, or goes on; with what the page's menu was last asked for on, where `here`. */
    begin(here: boolean): void {
        if (!here) {
            this.at = undefined;
        }
        this.end();
        const [pane, frame] = [document.createElement(`div`), document.createElement(`div`)];
        pane.style.cssText = PANE;
        frame.style.cssText = `${FRAME};display:none`;
        pane.append(frame);
        // What stands over the whole page by the engine's own hand (a dialog) is over any pane that is not in it.
        (document.querySelector(`dialog:modal`) ?? document.documentElement).append(pane);
        if (`showPopover` in pane) {
            pane.popover = `manual`;
            pane.showPopover();
        }
        [this.pane, this.frame] = [pane, frame];
        this.look();
    }

    end(): void {
        this.pane?.remove();
        [this.pane, this.frame, this.picked] = [undefined, undefined, undefined];
    }

    /** The last thing that went was a part of what was meant: what is around it goes too. */
    widen(): void {
        let around = this.last?.parentElement ?? null;
        while (around !== null && !isPage(around) && around.children.length === 1 && around.textContent === this.last?.textContent) {
            around = around.parentElement;
        }
        if (around !== null && !isPage(around)) {
            this.takes(around, true);
        }
    }

    private readonly pressed = (event: Event): void => {
        if (event.type === `contextmenu` && this.pane === undefined && event instanceof MouseEvent) {
            this.at = { x: event.clientX, y: event.clientY };
        }
        if (this.pane !== undefined) {
            swallow(event);
        }
    };

    private readonly clicked = (event: MouseEvent): void => {
        if (this.pane === undefined) {
            return;
        }
        swallow(event);
        if (event.isTrusted) {
            this.at = { x: event.clientX, y: event.clientY };
            this.look();
            if (this.picked !== undefined) {
                this.takes(this.picked, false);
            }
        }
    };

    private readonly moved = ({ clientX, clientY }: PointerEvent): void => {
        if (this.pane !== undefined) {
            this.at = { x: clientX, y: clientY };
            this.look();
        }
    };

    private readonly scrolled = (): void => {
        if (this.pane !== undefined) {
            this.look();
        }
    };

    private readonly typed = (event: KeyboardEvent): void => {
        if (this.pane !== undefined && event.key === `Escape`) {
            swallow(event);
            this.end();
            this.over();
        }
    };

    private takes(one: Element, instead: boolean): void {
        const at = nameOf(one);
        if (at === undefined) {
            return;
        }
        this.last = one;
        this.take({ at, frees: stops(one), instead });
        // It is gone once the app has said so: whatever was under it is what the pointer is on then.
        setTimeout(() => this.pane !== undefined && this.look(), 60);
    }

    /** Frames what is under the pointer. */
    private look(): void {
        const { at, frame } = this;
        const under = at === undefined ? undefined : document.elementsFromPoint(at.x, at.y).find((one) => this.pane?.contains(one) !== true);
        const whole = under === undefined || isPage(under) ? undefined : wholeOf(under);
        this.picked = whole;
        if (frame === undefined) {
            return;
        }
        if (whole === undefined) {
            frame.style.setProperty(`display`, `none`);
            return;
        }
        const { left, top, width, height } = whole.getBoundingClientRect();
        for (const [name, value] of Object.entries({ left, top, width, height })) {
            frame.style.setProperty(name, `${value}px`);
        }
        frame.style.setProperty(`display`, `block`);
    }
}
