import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { pinPrompt, watchLine } from "../promptPins";

// The scroller's one watcher over its prompts: which is stuck, told to each row, and `--chat-pin` written on its turn —
// measured together, so a render mounting many prompts costs one layout rather than one per prompt.

type Callback = (entries: { target: Element; isIntersecting?: boolean }[]) => void;
const intersections: { callback: Callback; observed: Set<Element> }[] = [];
const resizes: { callback: Callback; observed: Set<Element> }[] = [];

class FakeIntersection {
    readonly observed = new Set<Element>();
    constructor(readonly callback: Callback) {
        intersections.push(this);
    }
    observe(target: Element): void {
        this.observed.add(target);
    }
    unobserve(target: Element): void {
        this.observed.delete(target);
    }
    disconnect(): void {
        this.observed.clear();
    }
}
class FakeResize extends FakeIntersection {
    constructor(callback: Callback) {
        super(callback);
        intersections.pop();
        resizes.push(this);
    }
}

// A box whose top, and a row whose height, the test sets; each read is counted.
const reads = { scroller: 0, rows: 0 };
const scrollerAt = (top: number): HTMLElement => {
    const scroller = document.createElement(`div`);
    scroller.append(document.createElement(`div`));
    scroller.getBoundingClientRect = () => {
        reads.scroller += 1;
        // SAFETY: the watcher reads only `top` off the scroller's box.
        return { top } as DOMRect;
    };
    document.body.append(scroller);
    return scroller;
};
const promptAt = (scroller: HTMLElement, box: { top: number; height: number }) => {
    const host = document.createElement(`section`);
    const element = document.createElement(`div`);
    host.append(element);
    scroller.firstElementChild!.append(host);
    element.getBoundingClientRect = () => {
        reads.rows += 1;
        // SAFETY: the watcher reads only `top` and `height` off a prompt's box.
        return { top: box.top, height: box.height } as DOMRect;
    };
    const said: boolean[] = [];
    return { host, element, box, said, pinned: (value: boolean) => said.push(value) };
};
const settle = (): Promise<void> => new Promise((resolve) => queueMicrotask(resolve));

beforeEach(() => {
    intersections.length = 0;
    resizes.length = 0;
    reads.scroller = 0;
    reads.rows = 0;
    stubGlobal(`IntersectionObserver`, FakeIntersection);
    stubGlobal(`ResizeObserver`, FakeResize);
});

afterEach(() => {
    unstubAllGlobals();
    document.body.innerHTML = ``;
});

it(`measures the prompts one render mounted together, reading the scroller's edge once`, async () => {
    const scroller = scrollerAt(100);
    const above = promptAt(scroller, { top: 90, height: 40 });
    const below = promptAt(scroller, { top: 400, height: 30 });
    pinPrompt(scroller, above);
    pinPrompt(scroller, below);
    await settle();

    expect({ above: above.said, below: below.said }).toEqual({ above: [true], below: [false] });
    expect(reads.scroller).toBe(1);
    expect(intersections).toHaveLength(1);
    expect(resizes).toHaveLength(1);
    // The turn is told what its prompt covers while pinned: the row's height, less its 1px sticky offset.
    expect(above.host.style.getPropertyValue(`--chat-pin`)).toBe(`39px`);
});

it(`measures only the prompts on screen when the transcript scrolls`, async () => {
    const scroller = scrollerAt(100);
    const shown = promptAt(scroller, { top: 300, height: 40 });
    const hidden = promptAt(scroller, { top: 5_000, height: 40 });
    pinPrompt(scroller, shown);
    pinPrompt(scroller, hidden);
    await settle();
    intersections[0]!.callback([
        { target: shown.element, isIntersecting: true },
        { target: hidden.element, isIntersecting: false },
    ]);
    reads.rows = 0;
    hidden.said.length = 0;

    shown.box.top = 99;
    scroller.dispatchEvent(new Event(`scroll`));

    expect(shown.said.at(-1)).toBe(true);
    expect(hidden.said).toEqual([]);
    expect(reads.rows).toBe(1);
});

// Pinning collapses the prompt to one line, which shortens the transcript and drops the row by what it freed; below the
// edge by less than that, it is still the pinned one, or it would flip at frame rate at the foot of a turn.
it(`keeps a collapsed prompt pinned while it sits below the edge by less than its collapse freed`, async () => {
    const scroller = scrollerAt(100);
    const prompt = promptAt(scroller, { top: 90, height: 80 });
    pinPrompt(scroller, prompt);
    await settle();
    intersections[0]!.callback([{ target: prompt.element, isIntersecting: true }]);

    prompt.element.classList.add(`chat-prompt-pinned`);
    prompt.box.height = 30;
    prompt.box.top = 140;
    scroller.dispatchEvent(new Event(`scroll`));
    expect(prompt.said.at(-1)).toBe(true);

    // Past what it freed by more than the slack the scroll's rounding needs.
    prompt.box.top = 152;
    scroller.dispatchEvent(new Event(`scroll`));
    expect(prompt.said.at(-1)).toBe(false);
});

// The 2026-11-25 flicker, in the numbers it was reproduced with: 97.5px freed, but the clamped scroll position snaps to
// whole pixels and dropped the row 98. Measured against exactly what it freed, the row sat 0.06px past the line: loose
// it is stuck, collapsed it is not, at frame rate.
it(`keeps a collapsed prompt pinned when the scroll's pixel snap drops it a little further than it freed`, async () => {
    const scroller = scrollerAt(100);
    const prompt = promptAt(scroller, { top: 99.06, height: 154 });
    pinPrompt(scroller, prompt);
    await settle();
    intersections[0]!.callback([{ target: prompt.element, isIntersecting: true }]);
    expect(prompt.said.at(-1)).toBe(true);

    prompt.element.classList.add(`chat-prompt-pinned`);
    prompt.box.height = 56.5;
    prompt.box.top = 99.06 + 98;
    resizes[0]!.callback([{ target: prompt.element }]);
    expect(prompt.said.at(-1)).toBe(true);
});

// A long first prompt, pinned at the foot, scrolled back to the very top: it sits below the edge by less than its
// collapse freed, but nothing up there can carry it back over the edge, so it opens again.
it(`lets a collapsed prompt go at the top of a transcript taller than the pane`, async () => {
    const scroller = scrollerAt(100);
    Object.defineProperty(scroller, `scrollHeight`, { value: 3_000 });
    Object.defineProperty(scroller, `clientHeight`, { value: 800 });
    const prompt = promptAt(scroller, { top: 50, height: 200 });
    pinPrompt(scroller, prompt);
    await settle();
    intersections[0]!.callback([{ target: prompt.element, isIntersecting: true }]);
    expect(prompt.said.at(-1)).toBe(true);

    prompt.element.classList.add(`chat-prompt-pinned`);
    prompt.box.height = 60;
    // Scrolled all the way up: the row stands where it is laid out, 40px under the edge, well inside the 142px it freed.
    scroller.scrollTop = 0;
    prompt.box.top = 140;
    scroller.dispatchEvent(new Event(`scroll`));
    expect(prompt.said.at(-1)).toBe(false);
});

// The 2026-12-14 trap, in the numbers it was reproduced with: a first prompt 195px tall, 86px down. A 100px wheel step
// stuck it; anchoring scrolled back by the 132px its collapse freed, which from 100 is 0, where the row opened again —
// every step short of 132 came to nothing. Its collapse is drawn without anchoring, which comes back with the reader's
// next scroll: on again any sooner, Chromium made up the collapse after all and the trap was back (2026-12-28).
it(`draws a collapse near the top without scroll anchoring, so it cannot scroll the reader back to the top`, async () => {
    const scroller = scrollerAt(100);
    Object.defineProperty(scroller, `scrollHeight`, { value: 7_000 });
    Object.defineProperty(scroller, `clientHeight`, { value: 800 });
    Object.defineProperty(scroller, `scrollTop`, { value: 0, writable: true });
    const prompt = promptAt(scroller, { top: 186, height: 195 });
    pinPrompt(scroller, prompt);
    await settle();
    intersections[0]!.callback([{ target: prompt.element, isIntersecting: true }]);
    expect(prompt.said.at(-1)).toBe(false);

    scroller.scrollTop = 100;
    prompt.box.top = 99;
    scroller.dispatchEvent(new Event(`scroll`));
    expect(prompt.said.at(-1)).toBe(true);
    expect(scroller.style.getPropertyValue(`overflow-anchor`)).toBe(`none`);

    // Drawn collapsed where the reader scrolled to, stuck at the edge.
    prompt.element.classList.add(`chat-prompt-pinned`);
    prompt.box.height = 63;
    resizes[0]!.callback([{ target: prompt.element }]);
    expect(prompt.said.at(-1)).toBe(true);
    expect(scroller.style.getPropertyValue(`overflow-anchor`)).toBe(`none`);

    scroller.scrollTop = 140;
    scroller.dispatchEvent(new Event(`scroll`));
    expect(prompt.said.at(-1)).toBe(true);
    expect(scroller.style.getPropertyValue(`overflow-anchor`)).toBe(``);
});

// Scrolled further down than the row is tall, anchoring can take back all it frees, and holds the words under it still.
it(`leaves scroll anchoring on for a collapse the scroll position can absorb`, async () => {
    const scroller = scrollerAt(100);
    Object.defineProperty(scroller, `scrollTop`, { value: 1_600, writable: true });
    const prompt = promptAt(scroller, { top: 99, height: 196 });
    pinPrompt(scroller, prompt);
    await settle();

    expect(prompt.said.at(-1)).toBe(true);
    expect(scroller.style.getPropertyValue(`overflow-anchor`)).toBe(``);
});

it(`remeasures when the content grows, and lets go of everything with its last prompt`, async () => {
    const scroller = scrollerAt(100);
    const prompt = promptAt(scroller, { top: 300, height: 40 });
    const release = pinPrompt(scroller, prompt);
    await settle();
    intersections[0]!.callback([{ target: prompt.element, isIntersecting: true }]);

    prompt.box.top = 50;
    resizes[0]!.callback([{ target: scroller.firstElementChild! }]);
    expect(prompt.said.at(-1)).toBe(true);

    release();
    expect(prompt.host.style.getPropertyValue(`--chat-pin`)).toBe(``);
    expect({ intersection: intersections[0]!.observed.size, resize: resizes[0]!.observed.size }).toEqual({ intersection: 0, resize: 0 });
    const before = prompt.said.length;
    scroller.dispatchEvent(new Event(`scroll`));
    expect(prompt.said).toHaveLength(before);
});

// A turn is restyled by every write of `--chat-pin`, and only what sticks under a stuck prompt reads it.
it(`tells a turn what its prompt covers once it sticks, at one line, and not again as it lets go`, async () => {
    const scroller = scrollerAt(100);
    const first = promptAt(scroller, { top: 90, height: 80 });
    const second = promptAt(scroller, { top: 400, height: 80 });
    pinPrompt(scroller, first);
    pinPrompt(scroller, second);
    await settle();
    expect(second.host.style.getPropertyValue(`--chat-pin`)).toBe(``);

    first.element.classList.add(`chat-prompt-pinned`);
    first.box.height = 30;
    resizes[0]!.callback([{ target: first.element }]);
    expect(first.host.style.getPropertyValue(`--chat-pin`)).toBe(`29px`);

    // The next to stick has not drawn its one line yet, and is told it all the same.
    second.box.top = 90;
    scroller.dispatchEvent(new Event(`scroll`));
    expect(second.host.style.getPropertyValue(`--chat-pin`)).toBe(`29px`);

    first.element.classList.remove(`chat-prompt-pinned`);
    first.box.height = 80;
    first.box.top = 300;
    resizes[0]!.callback([{ target: first.element }]);
    expect(first.host.style.getPropertyValue(`--chat-pin`)).toBe(`29px`);
});

// The bar over the transcript gives its line to a stuck prompt (panel/line/barLine.ts).
it(`says how far below the edge the topmost prompt in view starts, until it is let go`, async () => {
    const scroller = scrollerAt(100);
    const told: number[] = [];
    const release = watchLine(scroller, (top) => told.push(top));
    expect(told).toEqual([Number.POSITIVE_INFINITY]);

    const first = promptAt(scroller, { top: 144, height: 40 });
    const second = promptAt(scroller, { top: 400, height: 40 });
    pinPrompt(scroller, first);
    pinPrompt(scroller, second);
    await settle();
    // Nothing scrolled: a prompt there is where the transcript begins.
    expect(told.at(-1)).toBe(Number.POSITIVE_INFINITY);

    const at = (scrolled: number, tops: [number, number]): number => {
        scroller.scrollTop = scrolled;
        [first.box.top, second.box.top] = tops;
        scroller.dispatchEvent(new Event(`scroll`));
        return told.at(-1)!;
    };
    expect(at(20, [124, 380])).toBe(24);
    expect(at(60, [99, 340])).toBe(0);
    // Its turn carried the first one off the top, and the next is on its way up.
    expect(at(340, [40, 160])).toBe(60);

    release();
    const before = told.length;
    at(400, [-20, 99]);
    expect(told).toHaveLength(before);
});
