// A turn never keeps a change from being made: without view transitions, for a reader who wants less motion, and walked with
// the keyboard, it is made in the very call. With them, the old screen stands until the new one is drawn, a second asking is
// the same turn, and nothing it wrote on the page outlives it.
import "@intentic/testing/dom";
import { canTurn, isTurning, turn, TURN_AS, turnPressed } from "@intentic/ui/motion";
import { regionWaits } from "../../../../ui/src/components/feedback/regionsOut";

const html = document.documentElement;
// What a browser does with the one it is given: takes its picture, has the page changed, plays, and is done when told.
let captures: { readonly change: () => Promise<void>; readonly end: () => void }[] = [];
const startViewTransition = (update: () => Promise<void>) => {
    const [updated, finished] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    captures.push({ change: () => Promise.resolve(update()).then(updated.resolve), end: finished.resolve });
    return { ready: updated.promise, finished: finished.promise, updateCallbackDone: updated.promise, skipTransition: finished.resolve };
};
let animated: string[] = [];
let playing = new Set<{ readonly cancel: () => void }>();
const press = (el: Element): boolean => el.dispatchEvent(new Event(`pointerdown`, { bubbles: true }));
const key = (): boolean => document.dispatchEvent(new Event(`keydown`));
const after = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const named = (): string[] => [...document.querySelectorAll<HTMLElement>(`[style*="view-transition-name"]`)].map((el) => el.textContent ?? ``);

beforeEach(() => {
    captures = [];
    animated = [];
    Object.assign(document, { startViewTransition });
    playing = new Set();
    Object.assign(html, {
        animate: (_frames: unknown, { pseudoElement }: { pseudoElement: string }) => {
            animated.push(pseudoElement);
            const one = { cancel: () => void playing.delete(one) };
            playing.add(one);
            return one;
        },
    });
    // jsdom lays nothing out: everything stands in one place, whole.
    jest.spyOn(Element.prototype, `getBoundingClientRect`).mockReturnValue({ left: 10, top: 10, right: 60, bottom: 30, width: 50, height: 20, x: 10, y: 10, toJSON: () => `` });
});
afterEach(async () => {
    captures.forEach(({ end }) => end());
    await after();
    jest.restoreAllMocks();
    document.body.innerHTML = ``;
    Reflect.deleteProperty(document, `startViewTransition`);
    Reflect.deleteProperty(html, `animate`);
});

it(`makes the change in the very call where the browser has no view transitions`, () => {
    Reflect.deleteProperty(document, `startViewTransition`);
    let isMade = false;
    void turn(() => (isMade = true));
    expect([canTurn(), isMade]).toEqual([false, true]);
});

it(`turns for a press of the pointer, and answers a key in the frame it is pressed`, () => {
    const made: string[] = [];
    key();
    void turnPressed(() => made.push(`key`));
    expect([made, captures.length]).toEqual([[`key`], 0]);
    press(document.body);
    void turnPressed(() => made.push(`pointer`));
    expect([made, captures.length]).toEqual([[`key`], 1]);
});

it(`holds the change until the browser has its picture, and leaves nothing of the turn on the page`, async () => {
    let isMade = false;
    let isOver = false;
    const turned = turn(() => (isMade = true), { way: `push`, over: () => (isOver = true) });
    expect([isMade, isTurning(), html.dataset[`turn`]]).toEqual([false, true, `push`]);
    await captures[0]?.change();
    await turned;
    expect([isMade, isOver]).toEqual([true, false]);
    captures[0]?.end();
    await after();
    expect([isOver, isTurning(), html.dataset[`turn`], named()]).toEqual([true, false, undefined, []]);
});

// A finished animation goes on holding the picture it was put on, and the next turn's pictures have the same names.
it(`leaves none of its animations holding the next turn's pictures`, async () => {
    document.body.innerHTML = `<section data-turn-panel="tabs@right">a file</section>`;
    void turn(() => (document.body.innerHTML = ``), { panel: `tabs` });
    await captures[0]?.change();
    await after();
    expect([animated, playing.size]).toEqual([[`::view-transition-old(root)`, `::view-transition-old(turn-panel)`], 2]);
    captures[0]?.end();
    await after();
    expect(playing.size).toBe(0);
});

it(`makes what asks to turn within a change part of that turn`, async () => {
    const made: string[] = [];
    void turn(() => {
        made.push(`press`);
        void turn(() => made.push(`its address`));
    });
    await captures[0]?.change();
    expect([made, captures.length]).toEqual([[`press`, `its address`], 1]);
});

it(`carries the pressed card's own name to the page it opens, and no other's`, async () => {
    const card = (name: string): string => `<button><span ${TURN_AS}="device:${name}">${name}</span></button>`;
    document.body.innerHTML = `${card(`ada`)}${card(`box`)}`;
    press(document.querySelectorAll(`button`)[1]!);
    void turn(() => (document.body.innerHTML = `<h1 ${TURN_AS}="device:box">box</h1>`));
    expect(named()).toEqual([`box`]);
    await captures[0]?.change();
    expect(named()).toEqual([`box`]);
    expect(document.querySelector(`h1`)?.style.getPropertyValue(`view-transition-name`)).toBe(`turn-as-0`);
});

it(`waits a moment for a region the change put up, and no longer than that`, async () => {
    const [near, far] = [{}, {}];
    void turn(() => regionWaits(near, true));
    const changed = captures[0]!.change();
    setTimeout(() => regionWaits(near, false), 20);
    const started = performance.now();
    await changed;
    expect(performance.now() - started).toBeLessThan(90);
    captures[0]!.end();
    await after();

    void turn(() => regionWaits(far, true));
    const late = performance.now();
    await captures[1]!.change();
    expect(performance.now() - late).toBeGreaterThan(90);
    expect(performance.now() - late).toBeLessThan(400);
    regionWaits(far, false);
});

// The browser hands whatever is pressed on its pictures to the root, where nobody is listening for it.
it(`ends at a press, which goes to what stands under the pointer`, async () => {
    document.body.innerHTML = `<button><i>Roles</i></button><p>words</p>`;
    const [icon, words] = [document.querySelector(`i`), document.querySelector(`p`)];
    let at: Element | null = icon;
    Object.assign(document, { elementFromPoint: () => at });
    const clicked: string[] = [];
    document.body.addEventListener(`click`, ({ target }) => clicked.push(target instanceof Element ? target.localName : ``));
    const onRoot = (...types: readonly string[]): void => types.forEach((type) => void html.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })));
    void turn(() => undefined);
    await captures[0]?.change();
    onRoot(`pointerdown`, `mousedown`);
    await after();
    expect([isTurning(), document.activeElement?.localName, clicked]).toEqual([false, `button`, []]);
    onRoot(`click`);
    expect(clicked).toEqual([`i`]);
    // Let go of somewhere else: no click, as anywhere.
    void turn(() => undefined);
    await captures[1]?.change();
    onRoot(`pointerdown`, `mousedown`);
    at = words;
    onRoot(`click`);
    expect(clicked).toEqual([`i`]);
    Reflect.deleteProperty(document, `elementFromPoint`);
});

// Last: it leaves the clock's word behind it that this machine is slow.
it(`gives up on turns for a while where the browser's pictures twice took too long`, async () => {
    jest.useFakeTimers({ doNotFake: [`queueMicrotask`, `setTimeout`, `clearTimeout`] });
    try {
        for (const index of [0, 1]) {
            expect(canTurn()).toBe(true);
            void turn(() => undefined);
            jest.advanceTimersByTime(150);
            await captures[index]?.change();
            captures[index]?.end();
            await after();
        }
        expect(canTurn()).toBe(false);
        jest.advanceTimersByTime(10 * 60_000);
        expect(canTurn()).toBe(true);
    } finally {
        jest.useRealTimers();
    }
});
