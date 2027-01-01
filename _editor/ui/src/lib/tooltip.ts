import type { Directive, DirectiveBinding } from "vue";
import { placeAnchored, type Side } from "./anchorPlacement.js";
import { isTip } from "./tipText.js";
import type { Signal } from "./tone.js";

/* `v-tooltip.top="'Archive'"`, the app's own hover label, replacing PrimeVue's directive.

   TWO SHAPES, ONE DIRECTIVE. A string is a label, and a label is a word or two: "Archive", "New tab". Anything that
   needs more is a `Tip`, drawn as a compact card: a short headline, its facts as label/figure rows, an optional
   key cap and one short closing line. A sentence of OURS in a hover box is read by nobody, so there is no third shape
   for one: `v-tooltip="{ title: 'Memory low', rows: [{ label: 'Resident', value: '7.4 GiB' }] }"`. The one sentence a
   card carries is somebody else's, quoted whole (`quote`): a provider's refusal is the fact itself, and paraphrasing
   it is how "your organization disabled access" became a bare "Error". */

const GAP = 6; // px between the anchor and the box
const EDGE = 8; // px of viewport kept clear on every side

type Modifier = Side | "overflow" | "lines";

/** Colours a tip's headline dot or one of its figures: the kit's own tone vocabulary (tone.ts). */
export type TipTone = Signal;

// `ok` and `warn` are the names this type had before there was one: retired here, still read at runtime because
// installed extensions built against the old type pass them through the host.
const toneOf = (tone: TipTone | `ok` | `warn`): Signal => (tone === `ok` ? `success` : tone === `warn` ? `warning` : tone);

/** One fact on a tip card: a word or two, and the figure or name it comes to. */
export interface TipRow {
    readonly label: string;
    readonly value: string | number;
    readonly tone?: TipTone | undefined;
}

/** One press a thing answers to that nothing on it shows: what it does, and the press. */
export interface TipWay {
    readonly label: string;
    readonly press: string;
}

/** A hover card, for what a one- or two-word label cannot say. Every part stays short: it is glanced at, not read.
 *  An absent part may be passed as `undefined`, so a card is one literal rather than a chain of conditional spreads. */
export interface Tip {
    /** The headline, a word or two: "Memory low", "Delete all". */
    readonly title: string;
    /** A shortcut, drawn as a key cap beside the headline: "Shift+Enter". */
    readonly keys?: string | undefined;
    /** A dot before the headline, for a state rather than an action. */
    readonly tone?: TipTone | undefined;
    /** The facts, one per row. Numbers and names, not clauses. */
    readonly rows?: readonly TipRow[] | undefined;
    /** Someone else's words, verbatim, under the headline: the refusal a provider sent, the line a command died on.
     *  The one part that may run to sentences, because rewording them loses what they say; clamped, never paraphrased. */
    readonly quote?: string | undefined;
    /** One closing line of a few words: "Can't be undone". */
    readonly note?: string | undefined;
    /** What the thing under the pointer does without a button for it, one per row, the press in a key cap: "Pin", by
     *  "Double-click". Last, and in the quiet ink: a reader learns it once and reads past it from then on. */
    readonly ways?: readonly TipWay[] | undefined;
}

/** What `v-tooltip` takes: a short label, a tip card, or nothing (no box). */
export type TooltipValue = string | Tip | false | null | undefined;

// What an anchor's box says, read once from the binding: a label's words, or a tip's parts.
type Said = { readonly kind: `label`; readonly text: string } | { readonly kind: `tip`; readonly tip: Tip };

interface TooltipState {
    said: Said | undefined;
    // What the box would say, as one string, so a re-render that rebuilds an equal `Tip` literal is not a change.
    key: string;
    side: Side;
    // `.overflow`: the anchor's text is the label, so it only earns a box while that text is actually cut off.
    overflowOnly: boolean;
    // `.lines`: the label is a short list, one reading per line, so its line breaks are kept rather than folded to spaces.
    lines: boolean;
    box: HTMLElement | undefined;
    show: () => void;
    hide: () => void;
    onKeydown: (event: KeyboardEvent) => void;
    onFocus: () => void;
    // Whether the pointer that last entered the anchor was a finger (onPointerEnter): the mouse events a touch screen
    // fires after a tap are not a hover, and a box built for one measures the page and then stays up under the finger.
    touched: boolean;
    onPointerEnter: (event: PointerEvent) => void;
    onMouseEnter: (event: MouseEvent) => void;
    onPointerDown: (event: PointerEvent) => void;
}

// Nothing to say is no box: a blank label, a tip with no headline, or no value at all.
const saidOf = (value: TooltipValue): Said | undefined => {
    if (!isTip(value)) {
        return value === false || value === null || value === undefined || value.trim() === `` ? undefined : { kind: `label`, text: value };
    }
    return value.title.trim() === `` ? undefined : { kind: `tip`, tip: value };
};

const states = new WeakMap<HTMLElement, TooltipState>();

// Where the pointer last pressed something with a hint. A press that rearranges what it was made on (a rail whose tiles
// change places) leaves another anchor under a pointer that never moved, and the browser reports that as entering it: the
// hint of a thing the reader did not point at, over the answer to their press. It shows once they point at it.
// allow(module-state): one pointer for the page, whatever it last pressed
let pressedAt: { readonly x: number; readonly y: number } | undefined;
// Within a pixel: a press carries fractions of one, the enter that follows it does not.
const unmoved = (event: MouseEvent): boolean =>
    pressedAt !== undefined && Math.abs(pressedAt.x - event.clientX) <= 1 && Math.abs(pressedAt.y - event.clientY) <= 1;

/* A HINT YIELDS TO A PANEL THE READER OPENED. A panel came from a press and a hint from a passing pointer, so where both
   would be up the panel wins, and the hint is never drawn rather than drawn over the panel or, where the panel is a
   window of its own (Intentic OS's sign panels), under it. Two cases:
   - the anchor's own panel is up (`aria-haspopup` with `aria-expanded="true"`): the panel is the answer, and the hint
     would hang over its top edge. A disclosure toggle carries `aria-expanded` with no popup, so its hint stays.
   - a surface holds the hints while a panel of its own is up (`holdTooltips`): none shows but on that panel. */
const panelUp = (el: HTMLElement): boolean => {
    const popup = el.getAttribute(`aria-haspopup`);
    return popup !== null && popup !== `false` && el.getAttribute(`aria-expanded`) === `true`;
};

interface Hold {
    readonly doc: Document;
    readonly keep: (() => Node | null | undefined) | undefined;
}
const holds = new Set<Hold>();
// The boxes up now, by the anchor they hang off, so a hold that starts can put away those it quiets.
const shown = new Map<TooltipState, HTMLElement>();

/* ONE HOVER SPEAKS FOR A WHOLE SURFACE, OR EACH MARK FOR ITSELF, NEVER BOTH. A surface with a hover card of its own (the
   agents board's cards) says there what its marks mean, so it wears `data-tips="presses"`: its marks raise nothing, and only
   its buttons and links keep their label, since what a press does is not a fact about the thing it sits on. */
const PRESS = `button, a, [role="button"]`;
const spokenFor = (el: HTMLElement): boolean => !el.matches(PRESS) && el.closest(`[data-tips]`)?.getAttribute(`data-tips`) === `presses`;

const quieted = (el: HTMLElement): boolean => {
    if (spokenFor(el)) {
        return true;
    }
    for (const hold of holds) {
        if (hold.doc === el.ownerDocument && hold.keep?.()?.contains(el) !== true) {
            return true;
        }
    }
    return false;
};

/** Quiets every `v-tooltip` in `doc` but those on `keep` (the panel the reader opened) until the returned release is
 *  called, and puts away a box already up that it quiets: what a surface holds while one of its panels is up. */
export const holdTooltips = (keep?: () => Node | null | undefined, doc: Document = document): (() => void) => {
    const hold: Hold = { doc, keep };
    holds.add(hold);
    // A Map lets an entry go mid-walk: `hide` deletes the one in hand.
    for (const [state, el] of shown) {
        if (quieted(el)) {
            state.hide();
        }
    }
    return () => {
        holds.delete(hold);
    };
};

// What the directive reads of its binding, so an element no template owns can be bound the same way (`tipOnHover`).
type Binding = Pick<DirectiveBinding<TooltipValue, Modifier>, "value" | "modifiers">;

const read = (binding: Binding): Pick<TooltipState, "said" | "key" | "side" | "overflowOnly" | "lines"> => {
    const said = saidOf(binding.value);
    return {
        said,
        key: said === undefined ? `` : said.kind === `label` ? said.text : JSON.stringify(said.tip),
        side:
            binding.modifiers.bottom === true
                ? `bottom`
                : binding.modifiers.left === true
                  ? `left`
                  : binding.modifiers.right === true
                    ? `right`
                    : `top`,
        overflowOnly: binding.modifiers.overflow === true,
        lines: binding.modifiers.lines === true,
    };
};

// A tip's parts as elements, every word a text node so a label can never inject markup.
const part = (doc: Document, tag: string, className: string, text?: string): HTMLElement => {
    const el = doc.createElement(tag);
    el.className = className;
    if (text !== undefined) {
        el.textContent = text;
    }
    return el;
};

const drawTip = (doc: Document, body: HTMLElement, tip: Tip): void => {
    const head = part(doc, `div`, `ui-tip-head`);
    if (tip.tone !== undefined) {
        const dot = part(doc, `span`, `ui-tip-dot`);
        dot.dataset[`tone`] = toneOf(tip.tone);
        head.appendChild(dot);
    }
    head.appendChild(part(doc, `span`, `ui-tip-title`, tip.title));
    if (tip.keys !== undefined && tip.keys.trim() !== ``) {
        head.appendChild(part(doc, `kbd`, `ui-tip-keys`, tip.keys));
    }
    body.appendChild(head);
    if (tip.quote !== undefined && tip.quote.trim() !== ``) {
        body.appendChild(part(doc, `blockquote`, `ui-tip-quote`, tip.quote.trim()));
    }
    const rows = (tip.rows ?? []).filter((row) => row.label.trim() !== `` && String(row.value).trim() !== ``);
    if (rows.length > 0) {
        const list = part(doc, `dl`, `ui-tip-rows`);
        for (const row of rows) {
            list.appendChild(part(doc, `dt`, ``, row.label));
            const value = part(doc, `dd`, ``, String(row.value));
            if (row.tone !== undefined) {
                value.dataset[`tone`] = toneOf(row.tone);
            }
            list.appendChild(value);
        }
        body.appendChild(list);
    }
    if (tip.note !== undefined && tip.note.trim() !== ``) {
        body.appendChild(part(doc, `div`, `ui-tip-note`, tip.note));
    }
    const ways = tip.ways ?? [];
    if (ways.length > 0) {
        const list = part(doc, `dl`, `ui-tip-ways`);
        for (const way of ways) {
            list.appendChild(part(doc, `dt`, ``, way.label));
            list.appendChild(part(doc, `dd`, ``)).appendChild(part(doc, `kbd`, `ui-tip-keys`, way.press));
        }
        body.appendChild(list);
    }
};

// Rounding hides sub-pixel differences that would otherwise read as "clipped" on every zoom level.
const isClipped = (el: HTMLElement): boolean =>
    Math.round(el.scrollWidth) > Math.round(el.clientWidth) || Math.round(el.scrollHeight) > Math.round(el.clientHeight);

// Where the box goes, in the anchor's own window: centred across the anchor on the wanted side, flipped only
// when that helps (placeAnchored's rule).
const place = (box: HTMLElement, anchor: DOMRect, wanted: Side, view: Window, gap: number): void => {
    const { width, height } = box.getBoundingClientRect();
    const placed = placeAnchored({
        anchor,
        box: { width, height },
        view: { width: view.innerWidth, height: view.innerHeight },
        side: wanted,
        cross: `center`,
        gap,
        edge: EDGE,
    });
    box.style.left = `${Math.round(placed.left)}px`;
    box.style.top = `${Math.round(placed.top)}px`;
};

// Most anchors need only the standard gap. One whose visible content overflows its box can declare a larger gap in px,
// so the tip clears what the reader sees rather than merely the element's layout box.
const gapOf = (el: HTMLElement, view: Window): number => {
    const declared = view.getComputedStyle(el).getPropertyValue(`--ui-tooltip-gap`);
    if (declared.trim() === ``) {
        return GAP;
    }
    const gap = Number.parseFloat(declared);
    return Number.isFinite(gap) ? gap : GAP;
};

const attach = (el: HTMLElement, binding: Binding): void => {
    const state: TooltipState = {
        ...read(binding),
        box: undefined,
        show: () => {
            state.hide();
            const said = state.said;
            if (said === undefined || (said.kind === `label` && state.overflowOnly && !isClipped(el)) || panelUp(el) || quieted(el)) {
                return;
            }
            // Uses the anchor's own document/window, whether it's on the page or a popped-out panel.
            const doc = el.ownerDocument;
            const view = doc.defaultView;
            if (view === null) {
                return;
            }
            const box = doc.createElement(`div`);
            box.className = `ui-tooltip`;
            box.setAttribute(`role`, `tooltip`);
            box.style.visibility = `hidden`; // measured before it is placed; revealed once it is
            const body = doc.createElement(`div`);
            body.className = `ui-tooltip-body ui-glass`;
            if (said.kind === `label`) {
                body.textContent = said.text; // a text node, so a label can never inject markup
                if (state.lines) {
                    body.style.whiteSpace = `pre-line`;
                }
            } else {
                box.classList.add(`ui-tooltip-card`);
                drawTip(doc, body, said.tip);
            }
            box.appendChild(body);
            doc.body.appendChild(box);
            place(box, el.getBoundingClientRect(), state.side, view, gapOf(el, view));
            box.style.visibility = ``;
            state.box = box;
            shown.set(state, el);
            // Scroll or resize moves the anchor from under a fixed box; capture catches whichever ancestor
            // scrolled.
            doc.addEventListener(`scroll`, state.hide, true);
            view.addEventListener(`resize`, state.hide);
        },
        hide: () => {
            const box = state.box;
            if (box === undefined) {
                return;
            }
            state.box = undefined;
            shown.delete(state);
            box.ownerDocument.removeEventListener(`scroll`, state.hide, true);
            box.ownerDocument.defaultView?.removeEventListener(`resize`, state.hide);
            box.remove();
        },
        onKeydown: (event) => {
            if (event.key === `Escape`) {
                state.hide();
            }
        },
        // Keyboard focus shows the label too; click-focus doesn't, or every pressed button would keep its tooltip
        // up.
        onFocus: () => {
            if (el.matches(`:focus-visible`)) {
                state.show();
            }
        },
        touched: false,
        onPointerEnter: (event) => {
            state.touched = event.pointerType === `touch`;
        },
        // A tap's compatibility `mouseenter` arrives after its touch `pointerenter`; a real mouse's after a mouse one.
        onMouseEnter: (event) => {
            if (!state.touched && !unmoved(event)) {
                state.show();
            }
        },
        // The press and not its click: a click's own handler may take this anchor off the page, and its listeners with it,
        // before the next of them runs.
        onPointerDown: (event) => {
            pressedAt = { x: event.clientX, y: event.clientY };
        },
    };
    states.set(el, state);
    el.addEventListener(`pointerenter`, state.onPointerEnter);
    el.addEventListener(`mouseenter`, state.onMouseEnter);
    el.addEventListener(`mouseleave`, state.hide);
    el.addEventListener(`pointerdown`, state.onPointerDown);
    el.addEventListener(`click`, state.hide);
    // A right click is no click, and the menu it opens stands where the label does.
    el.addEventListener(`contextmenu`, state.hide);
    el.addEventListener(`focus`, state.onFocus);
    el.addEventListener(`blur`, state.hide);
    el.addEventListener(`keydown`, state.onKeydown);
};

export const vTooltip: Directive<HTMLElement, TooltipValue, Modifier> = {
    mounted(el, binding) {
        attach(el, binding);
    },
    updated(el, binding) {
        const state = states.get(el);
        if (state === undefined) {
            return;
        }
        const next = read(binding);
        // `updated` fires on every re-render of the owning component, not just when the label changes, and a
        // chat mid-stream re-renders constantly. Rebuild the box only when it would actually say something
        // different, or a tooltip held open over a streaming panel would restart its fade on every frame. A `Tip` is
        // compared by what it says, since a template builds a fresh object literal on every render.
        const changed = next.key !== state.key || next.side !== state.side || next.overflowOnly !== state.overflowOnly || next.lines !== state.lines;
        Object.assign(state, next);
        if (changed && state.box !== undefined) {
            state.show();
        }
    },
    unmounted(el) {
        const state = states.get(el);
        if (state === undefined) {
            return;
        }
        state.hide();
        el.removeEventListener(`pointerenter`, state.onPointerEnter);
        el.removeEventListener(`mouseenter`, state.onMouseEnter);
        el.removeEventListener(`mouseleave`, state.hide);
        el.removeEventListener(`pointerdown`, state.onPointerDown);
        el.removeEventListener(`click`, state.hide);
        el.removeEventListener(`contextmenu`, state.hide);
        el.removeEventListener(`focus`, state.onFocus);
        el.removeEventListener(`blur`, state.hide);
        el.removeEventListener(`keydown`, state.onKeydown);
        states.delete(el);
    },
};

/** A tip on an element no template owns (words inside rendered markdown), bound on the pointer's first visit and shown
 *  at once; from then on it behaves as `v-tooltip` does. Call it from a delegated `mouseover` on the owning container. */
export const tipOnHover = (el: HTMLElement, value: TooltipValue): void => {
    if (states.has(el)) {
        return;
    }
    attach(el, { value, modifiers: {} });
    states.get(el)?.show();
};

// Every template's `v-tooltip` is type-checked against what the directive takes, so a sentence-shaped object or a
// misspelt `Tip` field is a build error rather than an empty box.
declare module "vue" {
    interface GlobalDirectives {
        vTooltip: typeof vTooltip;
    }
}
