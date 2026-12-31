import { showsHomeChat } from "../../lib/routes/home";
import { frameOf, pageOf, type RouteRead, routeSandbox } from "../../lib/routes/links";

// What a page turn does (pageTurn.ts draws it), worked out from the two addresses and from where things stand on the two
// pages.

/** Between two pages with the chat beside them, or to and from the assistant, which has the window to itself. */
export type Way = `page` | `to-assistant` | `from-assistant`;

type TurnRoute = RouteRead & { readonly name?: unknown };

/** Which way a navigation turns the page; nothing for one that stays on its page, or arrives by a motion of its own. */
export const wayOf = (to: TurnRoute, from: TurnRoute): Way | undefined => {
    if (frameOf(to) === undefined || frameOf(to) !== frameOf(from) || routeSandbox(to) !== routeSandbox(from)) {
        return undefined;
    }
    const isHome = showsHomeChat(to);
    if (isHome !== showsHomeChat(from)) {
        return isHome ? `to-assistant` : `from-assistant`;
    }
    const isSameView = pageOf(to) === pageOf(from) && to.params[`ext`] === from.params[`ext`];
    return isHome || isSameView ? undefined : `page`;
};

export type Box = Pick<DOMRect, `left` | `top` | `width` | `height`>;
/** Where what moves stands on one page, by the name it is captured under. */
export type Boxes = ReadonlyMap<string, Box>;

export interface Move {
    readonly name: string;
    readonly frames: Keyframe[];
}

const CHAT = `turn-chat`;
const COMPOSER = `turn-composer`;

/** The chat's column, where one of the two pages has it. */
export const chatWidth = (was: Boxes, is: Boxes): number => (was.get(CHAT) ?? is.get(CHAT))?.width ?? 0;

interface Place {
    readonly left: number;
    readonly top: number;
    readonly scale?: string;
    /** Unseen there: it comes up, or goes, over the half of the way next to the page it is on. */
    readonly gone?: true;
}
const frame = ({ left, top, scale = `1, 1`, gone }: Place): Keyframe => ({
    transform: `translate(${left}px, ${top}px) scale(${scale})`,
    opacity: gone === true ? 0 : 1,
});
const way = (from: Place, to: Place): Keyframe[] => [
    frame(from),
    ...(from.gone === to.gone ? [] : [{ opacity: 0, offset: 0.5 }]),
    frame(to),
];

// By the left where it is as near to both: the words fill the box and are read from there.
const isLeftIn = (box: Box, { left, width }: Box): boolean => left - box.left <= box.left + box.width - left - width + 1;

// Where something that stands in one box would stand in another: as far as it is from the corner it is nearest.
const seatIn = (box: Box, part: Box, other: Box): Place => ({
    left: other.left + part.left - box.left + (isLeftIn(box, part) ? 0 : other.width - box.width),
    top: other.top + part.top - box.top + (part.top + part.height / 2 - box.top < box.height / 2 ? 0 : other.height - box.height),
});

// What only one page has: where it is while the other is up, the page's own things (`mine`) told from the other's.
const elsewhere = (name: string, box: Box, mine: Boxes, others: Boxes): Place => {
    const [composer, met] = [mine.get(COMPOSER), others.get(COMPOSER)];
    if (composer !== undefined && met !== undefined && name !== CHAT) {
        return { ...seatIn(composer, box, met), gone: true };
    }
    const chat = mine.get(CHAT);
    return chat === undefined ? { left: box.left, top: box.top, gone: true } : { left: box.left + chat.width, top: box.top };
};

/**
 * The way of each thing between the page left (`was`) and the one opened (`is`). What both have travels. What only one has
 * goes with what it stands in: a press only the wider box has comes and goes inside it, the chat's column leaves by its
 * edge and takes along what stands on it, and anything else fades where it is.
 */
export const planMoves = (was: Boxes, is: Boxes): readonly Move[] =>
    [...new Set([...was.keys(), ...is.keys()])].map((name) => {
        const [before, after] = [was.get(name), is.get(name)];
        if (before === undefined) {
            return { name, frames: way(elsewhere(name, after!, is, was), after!) };
        }
        if (after === undefined) {
            return { name, frames: way(before, elsewhere(name, before, was, is)) };
        }
        // The frame of the box is the one thing drawn at another size on the way.
        if (name === COMPOSER) {
            return { name, frames: way({ left: before.left, top: before.top, scale: `${before.width / after.width}, ${before.height / after.height}` }, after) };
        }
        // Wider on one page than on the other, it keeps to the side of the box it stands on.
        const box = is.get(COMPOSER);
        const left = box === undefined || isLeftIn(box, after) ? before.left : before.left + before.width - after.width;
        return { name, frames: way({ left, top: before.top }, after) };
    });
