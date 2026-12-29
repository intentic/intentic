import { inCorridor, type Point } from "../../lib/pointerCorridor.js";

/* A POINTER ON ITS WAY INTO AN OPEN SUBMENU. The straight line from a row to the last rows it opened crosses the rows
 * under it, and a menu that follows every row entered shuts the list the hand is reaching for. While the pointer moves
 * towards that list, the rows it crosses are left alone; one it comes to rest on is entered after all. */

const ROW = `.p-contextmenu-item-content`;
const OPEN_LIST = `ul.p-contextmenu-submenu`;
/** How long a row the pointer rests on waits to be entered. */
const REST_MS = 120;

/** Has the menus of `view` leave alone the rows a pointer only crosses, until `signal` ends. */
export const aimIntoSubmenus = (view: Window, signal: AbortSignal): void => {
    let last: Point = { x: 0, y: 0 };
    let resting: ReturnType<typeof setTimeout> | undefined;
    const listBeside = (row: Element): Element | undefined => {
        const own = row.parentElement;
        const open = [...(own?.parentElement?.children ?? [])].find((other) => other !== own && other.querySelector(`:scope > ${OPEN_LIST}`) !== null);
        return open?.querySelector(`:scope > ${OPEN_LIST}`) ?? undefined;
    };
    const waitOn = (row: Element): void => {
        clearTimeout(resting);
        const at = last;
        resting = setTimeout(() => {
            if (!row.isConnected || !row.matches(`:hover`)) {
                return;
            }
            // Still on its way: looked at again once it is not.
            if (at.x !== last.x || at.y !== last.y) {
                waitOn(row);
                return;
            }
            row.dispatchEvent(new MouseEvent(`mouseenter`));
        }, REST_MS);
    };
    view.addEventListener(
        `mousemove`,
        (event) => {
            last = { x: event.clientX, y: event.clientY };
        },
        { signal, capture: true },
    );
    view.addEventListener(
        `mouseenter`,
        (event) => {
            const row = event.target;
            if (!event.isTrusted || !(row instanceof Element) || !row.matches(ROW)) {
                return;
            }
            clearTimeout(resting);
            const list = listBeside(row);
            if (list !== undefined && inCorridor({ x: event.clientX, y: event.clientY }, last, list.getBoundingClientRect())) {
                event.stopPropagation();
                waitOn(row);
            }
        },
        { signal, capture: true },
    );
    signal.addEventListener(`abort`, () => clearTimeout(resting), { once: true });
};
