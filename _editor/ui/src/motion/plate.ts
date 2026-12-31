import { onScopeDispose, type Ref, watch } from "vue";
import { lessMotion } from "./choice.js";
import { scrollPort } from "./fold.js";

// THE PLATE GLIDES (2026-12-31). Every pick in the app stands on one sheet of paper (../styles/utilities.css, THE PLATE), and
// a list has one of it: picked elsewhere, the sheet goes there, rather than going out under one row and coming up under
// another. It is drawn by the row it is going to, under every row's words (../styles/turn.css), and moved by `transform`
// alone, from where the last one was seen to stand: a second press on the way takes it on from there.
//
// Told by the rows' own classes, so a list says nothing, and a pick made by a link, a key or a press moves it alike.

const ON = [`ui-row-select-on`, `ui-segment-on`] as const;
const GLIDES = `data-plate-glides`;
const GLIDE: KeyframeAnimationOptions = { duration: 240, easing: `cubic-bezier(0.22, 1, 0.36, 1)` };

const isOnIn = (classes: string | null): boolean => ON.some((name) => classes?.split(` `).includes(name));

type Glide = { readonly row: HTMLElement; readonly move: Animation };

/** Has the plate of the one pick inside `host` glide between the rows it is on. `host` is a stacking context (`isolate`). */
export const usePlateGlide = (host: Readonly<Ref<HTMLElement | null | undefined>>, isOn: () => boolean = () => true): void => {
    let watching: MutationObserver | undefined;
    let gliding: Glide | undefined;
    let asked: { from: HTMLElement; to: HTMLElement } | undefined;

    const stop = (): void => {
        gliding?.move.cancel();
        gliding?.row.removeAttribute(GLIDES);
        gliding = undefined;
    };
    // Where the plate is drawn at this moment: on its row, or on the way to it.
    const plateAt = (row: HTMLElement): DOMRect => {
        const box = row.getBoundingClientRect();
        if (gliding?.row !== row) {
            return box;
        }
        const way = new DOMMatrix(getComputedStyle(row, `::before`).transform);
        return new DOMRect(box.left + way.e, box.top + way.f, box.width * way.a, box.height * way.d);
    };
    const glide = (): void => {
        const pick = asked;
        asked = undefined;
        if (pick === undefined || !pick.from.isConnected || !pick.to.isConnected) {
            stop();
            return;
        }
        // Out of one box that scrolls and into another, the way between them is under the edge of one: the pick is just there.
        const isOneList = scrollPort(pick.from) === scrollPort(pick.to);
        const was = plateAt(pick.from);
        const is = pick.to.getBoundingClientRect();
        stop();
        if (!isOneList || was.width === 0 || was.height === 0 || is.width === 0 || is.height === 0 || typeof pick.to.animate !== `function`) {
            return;
        }
        pick.to.setAttribute(GLIDES, ``);
        const move = pick.to.animate(
            [
                { transform: `translate(${was.left - is.left}px, ${was.top - is.top}px) scale(${was.width / is.width}, ${was.height / is.height})` },
                { transform: `none` },
            ],
            { ...GLIDE, pseudoElement: `::before` },
        );
        const mine = { row: pick.to, move };
        gliding = mine;
        move.finished.then(
            () => gliding === mine && stop(),
            () => undefined,
        );
    };
    const heard = (records: readonly MutationRecord[]): void => {
        // What each row was before all of this: of several words on one row, the first tells.
        const before = new Map<HTMLElement, boolean>();
        for (const { target, oldValue } of records) {
            if (target instanceof HTMLElement && !before.has(target)) {
                before.set(target, isOnIn(oldValue));
            }
        }
        const lost = [...before].filter(([row, was]) => was && !isOnIn(row.className)).map(([row]) => row);
        const gained = [...before].filter(([row, was]) => !was && isOnIn(row.className)).map(([row]) => row);
        const [from, to] = [lost[0], gained[0]];
        if (from === undefined || to === undefined || lost.length > 1 || gained.length > 1 || lessMotion()) {
            return;
        }
        if (asked === undefined) {
            // By the frame, not in the press: the browser has laid out by then what the press opened.
            requestAnimationFrame(glide);
        }
        asked = { from: asked?.from ?? from, to };
    };

    const rest = (): void => {
        watching?.disconnect();
        watching = undefined;
        asked = undefined;
        stop();
    };
    watch(
        () => (isOn() ? host.value : undefined),
        (el) => {
            rest();
            if (el === undefined || el === null || !(`MutationObserver` in globalThis)) {
                return;
            }
            watching = new MutationObserver(heard);
            watching.observe(el, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: [`class`] });
        },
        { flush: `post`, immediate: true },
    );
    onScopeDispose(rest);
};
