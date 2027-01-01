import type { Box, Boxes, Move } from "@intentic/ui/motion";
import type { LocationQuery } from "vue-router";
import { showsHomeChat } from "../../lib/routes/home";
import { frameOf, type PageName, pageOf, type RouteRead, routeSandbox } from "../../lib/routes/links";

// What a page turn does (pageTurn.ts draws it), worked out from the two addresses and from where things stand on the two
// pages.

/** Between two pages with the chat beside them, or to and from the assistant, which has the window to itself. */
export type Way = `page` | `to-assistant` | `from-assistant`;

export type TurnRoute = RouteRead & { readonly name?: unknown; readonly query?: LocationQuery };

// What of an address puts another thing on the page, where the page stays: a part of it, or one thing of its list opened.
// The rest of a query is what is typed, a row unfolded, a place scrolled to, and is answered where it is.
const OPENS = [`section`, `view`, `step`, `category`, `device`, `machine`, `transcript`, `watching`, `screen`, `setup`, `add`, `repo`, `ext`] as const;
// Pages whose address follows what the reader hops between inside them (an open file, a browser's tab), many times a
// minute: each is there in the frame it is asked for.
const HOPPED: ReadonlySet<PageName> = new Set([`workspace`, `browsers`, `terminal`, `chat`]);

const one = (value: unknown): string => (Array.isArray(value) ? value.join(`/`) : typeof value === `string` ? value : ``);

/** What a route shows on its page, by what names it in the address: the thing opened, then each part of a page. */
const shownOn = (route: TurnRoute): ReadonlyMap<string, string> =>
    new Map([
        ...Object.entries(route.params)
            .filter(([key]) => key !== `sandbox`)
            .map(([key, value]) => [key, one(value)] as const),
        ...OPENS.map((key) => [key, one(route.query?.[key])] as const),
    ]);
/** What of the address is not the same in the two, by its name. */
export const changedIn = (to: TurnRoute, from: TurnRoute): readonly string[] => {
    const [is, was] = [shownOn(to), shownOn(from)];
    return [...new Set([...is.keys(), ...was.keys()])].filter((key) => (is.get(key) ?? ``) !== (was.get(key) ?? ``));
};

const isSameView = (to: TurnRoute, from: TurnRoute): boolean => pageOf(to) === pageOf(from) && to.params[`ext`] === from.params[`ext`];

/**
 * Whether two addresses of one view show another thing on it, to somebody who did not only hop along inside it. A step back
 * through the files read is one step, and turns as the press that opened each of them did.
 */
const showsAnother = (to: TurnRoute, from: TurnRoute, isStep = false): boolean => {
    const page = pageOf(to);
    const isHopped = page === undefined || (HOPPED.has(page) && !(isStep && page === `workspace`));
    return !isHopped && changedIn(to, from).length > 0;
};

/** Which way a navigation turns the page; nothing for one that shows the same on it, or arrives by a motion of its own. */
export const wayOf = (to: TurnRoute, from: TurnRoute, popped?: `back` | `forward`): Way | undefined => {
    if (frameOf(to) === undefined || frameOf(from) === undefined || routeSandbox(to) !== routeSandbox(from)) {
        return undefined;
    }
    const isHome = showsHomeChat(to);
    if (isHome !== showsHomeChat(from)) {
        return isHome ? `to-assistant` : `from-assistant`;
    }
    return !isHome && (!isSameView(to, from) || showsAnother(to, from, popped !== undefined)) ? `page` : undefined;
};

/** On a phone: onto the screen it was opened from, off it again, or another part of the same one. */
export type PhoneWay = `push` | `pop` | `page`;

// Home's list of the sandboxes, which each one's conversation there is opened from.
const isHomeList = (route: TurnRoute): boolean => showsHomeChat(route) && routeSandbox(route) === undefined;
// What opens a thing of a page's list on a phone, rather than another part of it.
const ITEMS = [`device`, `machine`, `transcript`, `watching`, `screen`, `setup`, `add`, `diff`] as const;
// How deep a screen lies: the board, then a page the rail opens or an agent's, then a thing opened on that, a folder each
// time one is gone down into.
const depthOf = (route: TurnRoute): number => {
    if (isHomeList(route) || pageOf(route) === `agents`) {
        return 0;
    }
    const { sandbox: _sandbox, ext: _ext, id: _id, ...opened } = route.params;
    const folders = one(route.query?.[`dir`]).split(`/`).filter((name) => name !== ``);
    return 1 + folders.length + Object.values(opened).filter((value) => one(value) !== ``).length + ITEMS.filter((key) => one(route.query?.[key]) !== ``).length;
};

/** Which way a phone's screens go for a navigation; `popped` where it is one of the reader's history. */
export const phoneWayOf = (to: TurnRoute, from: TurnRoute, popped?: `back` | `forward`): PhoneWay | undefined => {
    const isOnHome = isHomeList(to) || (isHomeList(from) && showsHomeChat(to));
    if (frameOf(to) === undefined || frameOf(from) === undefined || (routeSandbox(to) !== routeSandbox(from) && !isOnHome)) {
        return undefined;
    }
    const isSame = isSameView(to, from) && showsHomeChat(to) === showsHomeChat(from) && !isOnHome;
    const page = pageOf(to);
    if (isSame && page !== `workspace` && (page === undefined || HOPPED.has(page))) {
        return undefined;
    }
    const deeper = depthOf(to) - depthOf(from);
    if (deeper !== 0) {
        return deeper > 0 ? `push` : `pop`;
    }
    if (isSame) {
        return showsAnother(to, from) ? `page` : undefined;
    }
    return popped === `back` ? `pop` : `push`;
};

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
