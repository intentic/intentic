// A turn never keeps a change from being made: without view transitions, for a reader who wants less motion, and walked with
// the keyboard, it is made in the very call. With them, the old screen stands until the new one is drawn, a second asking is
// the same turn, and nothing it wrote on the page outlives it. What is asked for while it plays has it arrive, never cut off. A screen opened for the first time is made ready under the
// picture of the one left and seen once: whole, or with its placeholders up where it is not whole in time.
import "@intentic/testing/dom";
import { canTurn, endTurn, isOpening, isTurning, turn, TURN_AS, type TurnOptions, turnPressed } from "@intentic/ui/motion";
import { standsFor } from "../../../../ui/src/motion/turn";
import { regionWaits, type Waiting } from "../../../../ui/src/components/feedback/regionsOut";

const html = document.documentElement;
// What a browser does with the one it is given: takes its picture, has the page changed, plays, and is done when told.
let captures: { readonly change: () => Promise<void>; readonly end: () => void }[] = [];
const startViewTransition = (update: () => Promise<void>) => {
    const [updated, finished] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    captures.push({ change: () => Promise.resolve(update()).then(updated.resolve), end: finished.resolve });
    return { ready: updated.promise, finished: finished.promise, updateCallbackDone: updated.promise, skipTransition: finished.resolve };
};
let animated: string[] = [];
const cuts = new Map<string, unknown>();
let playing = new Set<{ readonly cancel: () => void }>();
const press = (el: Element): boolean => el.dispatchEvent(new Event(`pointerdown`, { bubbles: true }));
const key = (): boolean => document.dispatchEvent(new Event(`keydown`));
const pressRoot = (types: readonly string[], x = 20): void =>
    types.forEach((type) => void html.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 20 })));
const after = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const named = (): string[] => [...document.querySelectorAll<HTMLElement>(`[style*="view-transition-name"]`)].map((el) => el.textContent ?? ``);

beforeEach(() => {
    captures = [];
    animated = [];
    Object.assign(document, { startViewTransition });
    playing = new Set();
    Object.assign(html, {
        animate: ([first]: Keyframe[], { pseudoElement }: { pseudoElement: string }) => {
            animated.push(pseudoElement);
            cuts.set(pseudoElement, first?.[`clipPath`]);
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
    expect([animated, playing.size]).toEqual([[`::view-transition-old(root)`, `::view-transition-group(turn-panel)`, `::view-transition-old(turn-panel)`], 3]);
    captures[0]?.end();
    await after();
    expect(playing.size).toBe(0);
});

// Its picture is square: it lay over the page's round corner, and over the rail that shows behind it, all the way out.
it(`cuts a folding panel by the round corners of the page it stands in, and leaves its shade out beside it`, async () => {
    const page = `overflow-x: hidden; border-left: 1px solid black; border-top-left-radius: 16px; border-bottom-left-radius: 16px`;
    document.body.innerHTML = `<main style="${page}"><aside data-turn-panel="index@left">places</aside></main>`;
    // The column is 50 by 20 at 10, 10: at the page's edges but for its foot, 5 past it.
    const own = { left: 9, top: 10, right: 409, bottom: 25, width: 400, height: 15, x: 9, y: 10, toJSON: () => `` };
    const main = document.querySelector(`main`);
    Object.assign(main ?? {}, { getBoundingClientRect: () => own });
    void turn(() => document.querySelector(`aside`)?.remove(), { panel: `index` });
    await captures[0]?.change();
    await after();
    expect(cuts.get(`::view-transition-group(turn-panel)`)).toBe(`inset(0px -1.25rem 5px 0px round 15px 0px 0px 15px / 16px 0px 0px 16px)`);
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

it(`has what travels to the screen opened there for its picture, as far as a near answer allows`, async () => {
    document.body.innerHTML = `<button><span ${TURN_AS}="device:ada">ada</span></button>`;
    press(document.querySelector(`button`)!);
    const answer = {};
    void turn(() => regionWaits(answer, true));
    const changed = captures[0]!.change();
    await after();
    document.body.innerHTML = `<h1 ${TURN_AS}="device:ada">ada</h1>`;
    regionWaits(answer, false);
    await changed;
    expect(document.querySelector(`h1`)?.style.getPropertyValue(`view-transition-name`)).toBe(`turn-as-0`);
});

describe(`a screen not seen before`, () => {
    // The picture of the screen left, going out: stood still for as long as the one opened is made ready under it.
    const opens = async (change: () => unknown, options?: TurnOptions) => {
        const given = Promise.withResolvers<void>();
        const picture = { effect: { pseudoElement: `::view-transition-old(root)` }, state: `running`, pause: () => (picture.state = `paused`), play: () => given.resolve(void (picture.state = `running`)) };
        Object.assign(document, { getAnimations: () => [picture] });
        void turn(change, options);
        await captures.at(-1)?.change();
        await after();
        return { picture, given: given.promise };
    };
    const waits = (how?: Waiting) => {
        const region = {};
        return { begin: () => regionWaits(region, true, how), answer: () => regionWaits(region, false) };
    };
    afterEach(() => Reflect.deleteProperty(document, `getAnimations`));

    it(`gives way at once where nothing is waited for`, async () => {
        const { picture } = await opens(() => undefined);
        expect([picture.state, isOpening()]).toEqual([`running`, false]);
    });

    it(`is seen once its answer is in, and what that answer asks for in turn`, async () => {
        const [page, part] = [waits(), waits()];
        const { picture, given } = await opens(page.begin, { hold: 60_000 });
        expect([picture.state, isOpening(), standsFor()]).toEqual([`paused`, true, 0]);
        part.begin();
        page.answer();
        await after();
        expect(picture.state).toBe(`paused`);
        part.answer();
        await given;
        expect([isOpening(), isTurning()]).toEqual([false, true]);
    });

    it(`is opened with its placeholders up where the answer is not in by then, and they are seen for a moment`, async () => {
        const page = waits();
        const { given } = await opens(page.begin, { hold: 20 });
        await given;
        expect(isOpening()).toBe(false);
        expect(standsFor()).toBeGreaterThan(0);
        page.answer();
    });

    it(`is waited for longer while there is nothing of it to show`, async () => {
        const page = waits({ isEmpty: () => true });
        const asked = performance.now();
        const { given } = await opens(page.begin, { hold: 100 });
        await given;
        expect(performance.now() - asked).toBeGreaterThan(390);
        page.answer();
    });

    it(`holds nobody for a region out of sight, or one that was waiting before the press`, async () => {
        const [under, older] = [waits({ at: () => ({ getBoundingClientRect: () => ({ top: 99_999, bottom: 99_999, left: 0, right: 50, width: 50 }) }) as Element }), waits()];
        older.begin();
        const { picture } = await opens(under.begin);
        expect([picture.state, isOpening()]).toEqual([`running`, false]);
        older.answer();
        under.answer();
    });

    it(`is the same turn where it sends on to another screen`, async () => {
        const page = waits();
        const { given } = await opens(page.begin, { hold: 60_000 });
        let isMade = false;
        void turn(() => (isMade = true));
        expect([isMade, captures.length]).toEqual([true, 1]);
        page.answer();
        await given;
    });

    it(`is there as soon as something is typed in it, and not for a key that goes somewhere else`, async () => {
        document.body.innerHTML = `<input>`;
        const page = waits();
        const { given } = await opens(page.begin, { hold: 60_000 });
        key();
        await after();
        expect(isOpening()).toBe(true);
        document.querySelector(`input`)?.focus();
        key();
        await given;
        expect(isOpening()).toBe(false);
        page.answer();
    });

    // What is under the pointer there has not been on the glass yet: no press was meant for it.
    it(`takes no press for what has not been seen of it, and one for what stood on the screen left`, async () => {
        document.body.innerHTML = `<nav><button>Workspace</button></nav><main></main>`;
        const clicked: string[] = [];
        document.body.addEventListener(`click`, ({ target }) => clicked.push(target instanceof Element ? (target.textContent ?? ``) : ``));
        const page = waits();
        await opens(
            () => {
                document.querySelector(`main`)!.innerHTML = `<button>Remove</button>`;
                page.begin();
            },
            { hold: 60_000 },
        );
        pressRoot([`pointerdown`, `mousedown`, `click`], 200);
        expect([clicked, isOpening()]).toEqual([[], true]);
        pressRoot([`pointerdown`, `mousedown`, `click`], 20);
        expect([clicked, isOpening()]).toEqual([[`Workspace`], true]);
        page.answer();
    });

    // The browser drops its pictures the moment an element it shows leaves the page: the half-made screen under them was seen.
    it(`keeps what it shows of the screen opened drawn when that goes, and gives it back to its page`, async () => {
        document.body.innerHTML = `<button><span ${TURN_AS}="device:ada">ada</span></button><main></main>`;
        press(document.querySelector(`button`)!);
        const page = waits();
        const main = document.querySelector(`main`)!;
        const { given } = await opens(
            () => {
                document.querySelector(`button`)?.remove();
                main.innerHTML = `<h1 ${TURN_AS}="device:ada">ada</h1>`;
                page.begin();
            },
            { hold: 60_000 },
        );
        const [head, title] = [main.querySelector(`h1`)!, main.firstElementChild!];
        const away = document.createElement(`div`);
        animated = [];
        away.append(head);
        await after();
        expect([head.isConnected, main.contains(head), away.contains(head), isOpening()]).toEqual([true, false, false, true]);
        // As it was on the screen left, for as long as that stands.
        expect(animated).toEqual([`::view-transition-new(turn-as-0)`, `::view-transition-group(turn-as-0)`, `::view-transition-old(turn-as-0)`]);
        page.answer();
        await given;
        captures.at(-1)?.end();
        await after();
        expect([away.firstElementChild === title, head.isConnected]).toEqual([true, false]);
    });

    it(`clears isOpening synchronously when endTurn cuts a held turn short`, async () => {
        const page = waits();
        await opens(page.begin, { hold: 60_000 });
        expect(isOpening()).toBe(true);
        endTurn();
        expect(isOpening()).toBe(false);
        page.answer();
    });

    it(`moves nothing to a page a second press has left again`, async () => {
        const part = document.body.appendChild(document.createElement(`form`));
        let isThere = true;
        const moved: string[] = [];
        const page = waits();
        const { given } = await opens(page.begin, {
            hold: 60_000,
            parts: () => new Map([[`turn-composer`, part]]),
            moves: () => {
                moved.push(isThere ? `there` : `elsewhere`);
                return [];
            },
            leads: () => isThere,
        });
        expect(moved).toEqual([`there`]);
        isThere = false;
        page.answer();
        await given;
        expect(moved).toEqual([`there`]);
    });
});

it(`makes what is asked for while the picture is taken right after what it was asked for`, async () => {
    const made: string[] = [];
    void turn(() => made.push(`first`));
    void turn(() => made.push(`second`));
    expect(made).toEqual([]);
    await captures[0]?.change();
    expect([made, captures.length]).toEqual([[`first`, `second`], 1]);
});

it(`has the one that plays arrive before the next begins, and its own end is not the next one's`, async () => {
    const over: string[] = [];
    const rates: number[] = [];
    const fading = { effect: { pseudoElement: `::view-transition-old(root)`, getComputedTiming: () => ({ endTime: 340 }) }, currentTime: 90, updatePlaybackRate: (rate: number) => void rates.push(rate) };
    void turn(() => undefined, { over: () => void over.push(`first`) });
    await captures[0]?.change();
    await after();
    Object.assign(document, { getAnimations: () => [fading] });
    void turn(() => undefined, { over: () => void over.push(`second`) });
    expect([captures.length, rates]).toEqual([1, [5]]);
    captures[0]?.end();
    await after();
    expect([captures.length, over]).toEqual([2, [`first`]]);
    Reflect.deleteProperty(document, `getAnimations`);
});

// The browser hands whatever is pressed on its pictures to the root, where nobody is listening for it.
it(`lands a quick second click while a turn runs and still delivers dblclick`, async () => {
    document.body.innerHTML = `<button><i>Card</i></button>`;
    const icon = document.querySelector(`i`)!;
    let at: Element = icon;
    Object.assign(document, { elementFromPoint: () => at });
    const events: string[] = [];
    document.body.addEventListener(`dblclick`, ({ target }) => events.push(`dblclick:${target instanceof Element ? target.localName : ``}`));
    document.body.addEventListener(`click`, ({ target }) => {
        events.push(`click:${target instanceof Element ? target.localName : ``}`);
        // The second click starts a new view transition before dblclick arrives.
        at = html;
        void turn(() => undefined);
    });
    void turn(() => undefined);
    await captures[0]?.change();
    await after();
    pressRoot([`pointerdown`, `mousedown`, `mouseup`, `click`, `dblclick`]);
    expect(events).toEqual([`click:i`, `dblclick:i`]);
    Reflect.deleteProperty(document, `elementFromPoint`);
});

it(`hits a data-turn-press container while the next screen is still held under the old one`, async () => {
    document.body.innerHTML = `<div role="group" data-turn-press><p>Card body</p></div>`;
    const region = {};
    const events: string[] = [];
    document.body.addEventListener(`click`, () => events.push(`click`));
    document.body.addEventListener(`dblclick`, () => events.push(`dblclick`));
    void turn(() => {
        regionWaits(region, true);
        return undefined;
    }, { hold: 60_000 });
    await captures[0]?.change();
    await after();
    expect(isOpening()).toBe(true);
    pressRoot([`pointerdown`, `mousedown`, `mouseup`, `click`, `dblclick`]);
    expect(events).toEqual([`click`, `dblclick`]);
    regionWaits(region, false);
});

it(`hands a press on to what stands under the pointer once it has arrived`, async () => {
    document.body.innerHTML = `<button><i>Roles</i></button><p>words</p>`;
    const [icon, words] = [document.querySelector(`i`), document.querySelector(`p`)];
    let at: Element | null = icon;
    Object.assign(document, { elementFromPoint: () => at });
    const clicked: string[] = [];
    document.body.addEventListener(`click`, ({ target }) => clicked.push(target instanceof Element ? target.localName : ``));
    void turn(() => undefined);
    await captures[0]?.change();
    await after();
    pressRoot([`pointerdown`, `mousedown`]);
    await after();
    expect([isTurning(), document.activeElement?.localName]).toEqual([true, `body`]);
    captures[0]?.end();
    await after();
    expect([isTurning(), document.activeElement?.localName, clicked]).toEqual([false, `button`, []]);
    pressRoot([`click`]);
    expect(clicked).toEqual([`i`]);
    // A tap is over before that: it is on the page at once.
    void turn(() => undefined);
    await captures[1]?.change();
    await after();
    pressRoot([`pointerdown`, `mousedown`, `click`]);
    expect(clicked).toEqual([`i`, `i`]);
    // Let go of somewhere else: no click, as anywhere.
    await after();
    void turn(() => undefined);
    await captures[2]?.change();
    await after();
    pressRoot([`pointerdown`, `mousedown`]);
    captures[2]?.end();
    await after();
    at = words;
    pressRoot([`click`]);
    expect(clicked).toEqual([`i`, `i`]);
    Reflect.deleteProperty(document, `elementFromPoint`);
});

// Last: it leaves the clock's word behind it that this machine is slow.
it(`gives up on turns for a while where the browser's pictures twice took too long`, async () => {
    jest.useFakeTimers({ doNotFake: [`queueMicrotask`, `setTimeout`, `clearTimeout`] });
    try {
        for (const index of [0, 1]) {
            expect(canTurn()).toBe(true);
            void turn(() => undefined);
            jest.advanceTimersByTime(200);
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
