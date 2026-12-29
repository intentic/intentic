import { nextTick, onBeforeUpdate, onMounted, onUpdated, type Ref, shallowReactive } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { lessMotion, slideFrom, stopSlide } from "@intentic/ui/motion";
import { type BoardPicture, flickerReporter } from "./laneFlicker";
import { LANE_ORDER } from "./laneGroups";

// Where the cards stand on screen and how they move between renders: a card changing lanes flies from where it stood,
// with elevation and a landing pulse, and the cards it left close ranks, as do the cards below a tray that opened or
// shut (@intentic/ui/motion, fold.ts). Measured across the render that moved them (FLIP), the only moment that knows both places.

// Where a card stands: its box on screen and the lane it is in.
interface CardPlace {
    readonly rect: Pick<DOMRect, `left` | `top`>;
    readonly lane: FleetLane;
}

type CardMove = { readonly kind: `flight`; readonly dx: number; readonly dy: number } | { readonly kind: `reflow`; readonly dy: number };

// How a card moved across one render: a flight when it changed lanes, a reflow within one while no filter is on, and
// nothing when it stayed put. Offsets run from where it is now back to where it was (px).
const cardMove = (before: CardPlace, after: CardPlace, filtering: boolean): CardMove | undefined => {
    const dx = before.rect.left - after.rect.left;
    const dy = before.rect.top - after.rect.top;
    if (dx === 0 && dy === 0) {
        return undefined;
    }
    if (before.lane !== after.lane) {
        return { kind: `flight`, dx, dy };
    }
    return filtering ? undefined : { kind: `reflow`, dy };
};

// Whether a card `height` tall is on the screen anywhere on its way between two tops. A running slide holds a compositor
// layer per card, and a landing at the head of an unfolded Finished lane moves every card in it, nearly all out of sight.
const slidesInSight = (from: number, to: number, height: number, screen: number): boolean =>
    Math.min(from, to) < screen && Math.max(from, to) + height > 0;

const laneHolding = (lanes: Record<FleetLane, readonly FleetAgent[]>, id: string): FleetLane | undefined =>
    LANE_ORDER.find((lane) => lanes[lane].some((agent) => agent.id === id));

// Which cards stand in which lane, in order: the only thing a render can change that moves a card between places. The
// board re-renders about once a second per running turn (a clock, a status line), and measuring every card twice around
// each of those renders forced two full-board layouts for motion that could not exist.
const laneOrder = (lanes: Record<FleetLane, readonly FleetAgent[]>): string =>
    LANE_ORDER.map((lane) => lanes[lane].map((agent) => agent.id).join(`,`)).join(`|`);

const laneOfEl = (el: HTMLElement): FleetLane | undefined => el.closest<HTMLElement>(`section[data-lane]`)?.dataset[`lane`] as FleetLane | undefined;

// A card as it is drawn, laid over the board where the card stands: nothing to press, find or read out.
const flyingCopy = (card: HTMLElement, board: HTMLElement): HTMLElement => {
    const copy = card.cloneNode(true) as HTMLElement;
    const from = board.getBoundingClientRect();
    const at = card.getBoundingClientRect();
    copy.inert = true;
    copy.setAttribute(`aria-hidden`, `true`);
    Object.assign(copy.style, {
        position: `absolute`,
        left: `${at.left - from.left + board.scrollLeft}px`,
        top: `${at.top - from.top + board.scrollTop}px`,
        width: `${at.width}px`,
        height: `${at.height}px`,
        margin: `0`,
        opacity: ``,
        pointerEvents: `none`,
    });
    board.append(copy);
    return copy;
};

// The flight itself is `transform` alone, so the compositor carries it through whatever the landing render costs the
// main thread; the lift (shadow, stacking) and the landing pulse are paint, on effects of their own, and the shadow has
// only a first keyframe, so it eases into the card's own at rest rather than snapping to none and back.
// What flies is a copy over the board, the card itself unseen until it lands: a lane's cards stand in a box that scrolls
// (laneBox.ts), which would cut off all of the way there but its own stretch.
const flyCard = (card: HTMLElement, dx: number, dy: number): void => {
    const timing = { duration: 260, easing: `cubic-bezier(0.2, 0, 0, 1)` };
    const board = card.closest<HTMLElement>(`.agents-board`);
    const el = board === null ? card : flyingCopy(card, board);
    if (el !== card) {
        card.animate([{ opacity: 0 }, { opacity: 0 }], timing);
    }
    const animation = el.animate(
        [{ transform: `translate3d(${dx}px, ${dy}px, 0) scale(1.02)` }, { transform: `translate3d(0, 0, 0) scale(1)` }],
        timing,
    );
    el.animate([{ boxShadow: `0 12px 28px -4px rgba(0, 0, 0, 0.28), 0 8px 10px -4px rgba(0, 0, 0, 0.2)`, zIndex: 40 }, { zIndex: 40 }], timing);
    if (el !== card) {
        // Settled either way, landed or cut short: the copy is not left over the board.
        const drop = (): void => el.remove();
        animation.finished.then(drop, drop);
    }
    animation.onfinish = () => {
        card.animate(
            [
                { outline: `2px solid color-mix(in srgb, var(--color-primary-500) 70%, transparent)`, outlineOffset: `1px` },
                { outline: `2px solid transparent`, outlineOffset: `1px` },
            ],
            {
                duration: 600,
                easing: `cubic-bezier(0.2, 0, 0, 1)`,
            },
        );
    };
};

// A card and the tray riding under it move as one unit (AgentsView's `data-fold-unit` wrapper, the card first in it), so
// a card closing ranks carries its children rather than leaving them to jump; a child's row, registered here too
// (setRowEl), rides inside its card's unit. The card heads its unit from inside whatever holds it there (the SwipeRow a
// touch screen swipes it aside with), so it is the unit's first child or inside it; a row is in the tray after it.
const unitOf = (el: HTMLElement): HTMLElement | undefined => el.closest<HTMLElement>(`[data-fold-unit]`) ?? undefined;
const heads = (el: HTMLElement, unit: HTMLElement | undefined): unit is HTMLElement => unit?.firstElementChild?.contains(el) === true;

// A group's rows stand on one panel under one head (LaneGroupBlock), which move with them: the block slides whole, and a
// row in it only by what its own move exceeds the block's. Until 2026-12-24 the panel was already in place while its rows
// were still sliding in from outside it.
const BLOCK = `[data-lane-panel]`;
const blockOf = (el: HTMLElement): HTMLElement | undefined => el.closest<HTMLElement>(BLOCK) ?? undefined;
// How far each block moved from where it stood, less a move nobody can see.
const blockMoves = (before: ReadonlyMap<HTMLElement, number>): Map<HTMLElement, number> =>
    new Map(
        [...before].flatMap(([block, was]) => {
            const { top, height } = block.getBoundingClientRect();
            const seen = block.isConnected && Math.abs(was - top) >= 0.5 && slidesInSight(was, top, height, globalThis.innerHeight);
            return seen ? [[block, was - top] as const] : [];
        }),
    );

// How a drawn card moved from where it stood, less a reflow nobody can see. A card moves its whole unit, whose tray can be
// in sight under a card that is not.
const moveInSight = (el: HTMLElement, was: CardPlace, filtering: boolean): CardMove | undefined => {
    const lane = laneOfEl(el);
    const rect = el.getBoundingClientRect();
    const move = lane === undefined ? undefined : cardMove(was, { rect, lane }, filtering);
    if (move?.kind !== `reflow`) {
        return move;
    }
    const unit = unitOf(el);
    const height = heads(el, unit) ? unit.getBoundingClientRect().height : rect.height;
    return slidesInSight(was.rect.top, rect.top, height, globalThis.innerHeight) ? move : undefined;
};

// A slide still running would be read as where a card, its unit or its group's block now stands.
const stopSlides = (cards: readonly HTMLElement[], blocks: Iterable<HTMLElement>): void => {
    for (const el of cards) {
        stopSlide(el);
        const unit = unitOf(el);
        if (unit !== undefined) {
            stopSlide(unit);
        }
    }
    for (const block of blocks) {
        stopSlide(block);
    }
};

type CardMoved = readonly [HTMLElement, CardMove];
type Slides = ReadonlyMap<HTMLElement, number>;
const slideOf = (carrier: HTMLElement | undefined, slides: Slides): number | undefined => (carrier === undefined ? undefined : slides.get(carrier));
const slideOwn = (el: HTMLElement, dy: number): void => {
    if (Math.abs(dy) >= 0.5) {
        slideFrom(el, dy);
    }
};

// Each card's move, less what carries it there already: the block it stands in, and a row the unit it rides in.
const playMove = ([el, move]: CardMoved, units: Slides, blocks: Slides): void => {
    const ridden = slideOf(blockOf(el), blocks) ?? 0;
    if (move.kind === `flight`) {
        flyCard(el, move.dx, move.dy - ridden);
        return;
    }
    const unit = unitOf(el);
    if (heads(el, unit)) {
        slideOwn(unit, move.dy - ridden);
        return;
    }
    slideOwn(el, move.dy - (slideOf(unit, units) ?? ridden));
};
const playMoves = (moves: readonly CardMoved[], blocks: Slides): void => {
    const units = new Map<HTMLElement, number>();
    for (const [el, move] of moves) {
        const unit = unitOf(el);
        if (move.kind === `reflow` && heads(el, unit)) {
            units.set(unit, move.dy);
        }
    }
    for (const [block, dy] of blocks) {
        slideFrom(block, dy);
    }
    for (const moved of moves) {
        playMove(moved, units, blocks);
    }
};

export interface MotionHost {
    // The board's lanes, where each card is about to stand.
    readonly lanes: Readonly<Ref<Record<FleetLane, FleetAgent[]>>>;
    readonly filtering: Readonly<Ref<boolean>>;
    // The card in the pointer's hand (useAgentDrag) moves with the ghost, not here.
    readonly drag: { readonly draggedId: Readonly<Ref<string | undefined>>; readonly dragging: Readonly<Ref<boolean>> };
    // What opens and shuts the trays under the cards (ChildRows): a render that moves it moves the cards below a tray.
    readonly folds?: () => string;
}

// The cards' elements for the component that draws them: registered through each card's `:ref`, snapshotted before
// every render and animated after it; called from that component's setup, since it hooks its renders.
export const useLaneMotion = (host: MotionHost) => {
    const cardEls = new Map<string, HTMLElement>();
    // Written through, so what follows one card (the selection's dock) hears of its element; read raw everywhere here, since
    // the board's own render asks after every card and must not be redrawn by one arriving.
    const heard = shallowReactive(cardEls);
    const before = new Map<string, CardPlace>();
    const blocksBefore = new Map<HTMLElement, number>();
    // AgentCard is a component, so the ref is its instance, not an element; `$el` is its root div.
    const setCardEl = (id: string, el: unknown): void => {
        const root = (el as { $el?: unknown } | null)?.$el;
        if (root instanceof HTMLElement) {
            heard.set(id, root);
        } else {
            const existing = cardEls.get(id);
            if (existing) {
                // Vue clears the ref before an unmounted card leaves the document. Wait out the patch: a card merely moved
                // between lanes is still connected and stays registered; one taken away is forgotten, which also retracts
                // the selection dock that was pointing at it.
                queueMicrotask(() => {
                    if (!existing.isConnected && heard.get(id) === existing) {
                        heard.delete(id);
                    }
                });
            }
        }
    };
    // Moving between lanes bypasses the CSS transition, so the card flies from its previous coordinates without ghosting.
    const isMovingLane = (id: string): boolean => {
        const el = cardEls.get(id);
        if (!el || !el.isConnected) {
            return false;
        }
        const prevLane = laneOfEl(el);
        const nextLane = laneHolding(host.lanes.value, id);
        return prevLane !== undefined && nextLane !== undefined && prevLane !== nextLane;
    };
    // The order and folds last drawn, against which a render is asked whether anything can have moved.
    const motionKey = (): string => `${laneOrder(host.lanes.value)}#${host.folds?.() ?? ``}`;
    let drawn: string | undefined;
    onMounted(() => {
        drawn = motionKey();
    });
    // Every read before any write, here and after the render, so a render that moves cards is laid out once, not once
    // per card.
    onBeforeUpdate(() => {
        before.clear();
        blocksBefore.clear();
        if (motionKey() === drawn) {
            return;
        }
        const leaving: HTMLElement[] = [];
        const sections = new Set<Element>();
        for (const [id, el] of cardEls) {
            if (!el.isConnected) {
                heard.delete(id);
                continue;
            }
            const currentLane = laneOfEl(el);
            if (!currentLane) {
                continue;
            }
            const rect = el.getBoundingClientRect();
            // Folded away behind "earlier", it stood nowhere to move from: it appears where it now is.
            if (rect.width === 0) {
                continue;
            }
            before.set(id, { rect, lane: currentLane });
            sections.add(el.closest(`[data-lane]`)!);
            const nextLane = laneHolding(host.lanes.value, id);
            if (nextLane !== undefined && nextLane !== currentLane) {
                leaving.push(el);
            }
        }
        // Every panel of a lane that holds a card, a folded one with no row of its own to be found by included.
        for (const block of [...sections].flatMap((section) => [...section.querySelectorAll<HTMLElement>(BLOCK)])) {
            blocksBefore.set(block, block.getBoundingClientRect().top);
        }
        for (const el of leaving) {
            el.style.opacity = `0`;
            el.style.pointerEvents = `none`;
        }
    });
    const canAnimate = (id: string, el: HTMLElement): boolean =>
        el.isConnected && !(host.drag.draggedId.value === id && host.drag.dragging.value) && typeof el.animate === `function`;
    onUpdated(() => {
        drawn = motionKey();
        if (before.size === 0) {
            return;
        }
        if (!lessMotion()) {
            const moving = [...cardEls].filter(([id, el]) => before.has(id) && canAnimate(id, el));
            stopSlides(moving.map(([, el]) => el), blocksBefore.keys());
            const moves = moving.flatMap(([id, el]): CardMoved[] => {
                const move = moveInSight(el, before.get(id)!, host.filtering.value);
                return move === undefined ? [] : [[el, move]];
            });
            playMoves(moves, moving.length === 0 || host.filtering.value ? new Map() : blockMoves(blocksBefore));
        }
        before.clear();
    });
    // Awaited, since the card may not be drawn on the tick it is asked for (the window pins it, the focus flow uncovers
    // it); `nearest` leaves an already-visible card alone.
    const revealCard = async (id: string): Promise<void> => {
        await nextTick();
        cardEls.get(id)?.scrollIntoView({ block: `nearest` });
    };
    // The card or row the board draws for a session, followed as it is drawn, moved to another lane or taken away.
    const elementOf = (id: string): HTMLElement | undefined => heard.get(id);
    return { setCardEl, isMovingLane, revealCard, elementOf };
};

/**
 * Hands the picture the board drew to a flicker report after every render (laneFlicker.ts): a board flipping between
 * the same two pictures is reported once, with what flipped. Read after a render, once everything it names exists.
 */
export const useFlickerReport = (picture: () => BoardPicture): void => {
    const heard = flickerReporter();
    onUpdated(() => heard(picture()));
};
