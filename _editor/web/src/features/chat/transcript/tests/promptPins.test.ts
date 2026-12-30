import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { pinPrompt, type PromptStand, watchLine } from "../promptPins";

// The scroller's one watcher over its prompts: which stands as its turn's title, told to each row and measured together, so a
// render mounting many prompts costs one layout rather than one per prompt.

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

// A box whose top, and a turn whose ends and mark, the test sets; each read of a turn is counted.
const reads = { scroller: 0, turns: 0 };
const scrollerAt = (top: number): HTMLElement => {
    const scroller = document.createElement(`div`);
    scroller.append(document.createElement(`div`));
    scroller.getBoundingClientRect = () => {
        reads.scroller += 1;
        return new DOMRect(0, top, 0, 0);
    };
    scroller.scrollTop = 1_000;
    document.body.append(scroller);
    return scroller;
};
// `mark` is where the edge finds the prompt arrived as a title, 60px after it set off; `bottom` is where its answer ends.
const WAY = 60;
const promptAt = (scroller: HTMLElement, box: { top: number; mark: number; bottom: number }) => {
    const turn = document.createElement(`section`);
    const mark = document.createElement(`i`);
    turn.append(mark);
    scroller.firstElementChild!.append(turn);
    turn.getBoundingClientRect = () => {
        reads.turns += 1;
        return new DOMRect(0, box.top, 0, box.bottom - box.top);
    };
    mark.getBoundingClientRect = () => new DOMRect(0, box.mark - WAY, 0, WAY);
    const said: boolean[] = [];
    const stood: PromptStand[] = [];
    const stands = (stand: PromptStand): void => {
        stood.push(stand);
        said.push(stand.pinned);
    };
    return { turn, mark, box, said, stood, stands };
};
const scrolledBy = (scroller: HTMLElement, by: number, prompts: readonly { box: { top: number; mark: number; bottom: number } }[]): void => {
    scroller.scrollTop += by;
    for (const { box } of prompts) {
        box.top -= by;
        box.mark -= by;
        box.bottom -= by;
    }
    scroller.dispatchEvent(new Event(`scroll`));
};
const settle = (): Promise<void> => new Promise((resolve) => queueMicrotask(resolve));

beforeEach(() => {
    intersections.length = 0;
    resizes.length = 0;
    reads.scroller = 0;
    reads.turns = 0;
    stubGlobal(`IntersectionObserver`, FakeIntersection);
    stubGlobal(`ResizeObserver`, FakeResize);
});

afterEach(() => {
    unstubAllGlobals();
    document.body.innerHTML = ``;
});

it(`measures the prompts one render mounted together, reading the scroller's edge once`, async () => {
    const scroller = scrollerAt(100);
    const above = promptAt(scroller, { top: 20, mark: 90, bottom: 380 });
    const below = promptAt(scroller, { top: 400, mark: 470, bottom: 900 });
    pinPrompt(scroller, above);
    pinPrompt(scroller, below);
    await settle();

    expect({ above: above.said, below: below.said }).toEqual({ above: [true], below: [false] });
    expect(reads.scroller).toBe(1);
    expect(intersections).toHaveLength(1);
    expect(resizes).toHaveLength(1);
});

it(`measures only the turns near the screen when the transcript scrolls`, async () => {
    const scroller = scrollerAt(100);
    const shown = promptAt(scroller, { top: 150, mark: 220, bottom: 900 });
    const hidden = promptAt(scroller, { top: 5_000, mark: 5_070, bottom: 6_000 });
    pinPrompt(scroller, shown);
    pinPrompt(scroller, hidden);
    await settle();
    intersections[0]!.callback([
        { target: shown.turn, isIntersecting: true },
        { target: hidden.turn, isIntersecting: false },
    ]);
    reads.turns = 0;
    hidden.said.length = 0;

    scrolledBy(scroller, 130, [shown]);

    expect(shown.said.at(-1)).toBe(true);
    expect(hidden.said).toEqual([]);
    expect(reads.turns).toBe(1);
});

// The bubble is on its way until then, and takes the presses meant for it.
it(`makes a prompt the title once it has rolled up, and gives it back at the same place`, async () => {
    const scroller = scrollerAt(100);
    const prompt = promptAt(scroller, { top: 110, mark: 180, bottom: 900 });
    pinPrompt(scroller, prompt);
    await settle();

    const at = (by: number): boolean | undefined => {
        scrolledBy(scroller, by, [prompt]);
        return prompt.said.at(-1);
    };
    expect([at(60), at(19), at(1), at(-1)]).toEqual([false, false, true, false]);
});

// Its title is lit by the scroll alone, which no script is quick enough for: it has to be drawn before it is due.
it(`has a prompt's title drawn before the prompt sets off, and not while it is far down the screen`, async () => {
    const scroller = scrollerAt(100);
    const prompt = promptAt(scroller, { top: 600, mark: 670, bottom: 1_500 });
    pinPrompt(scroller, prompt);
    await settle();
    expect(prompt.stood.at(-1)).toMatchObject({ near: false, pinned: false });
    scrolledBy(scroller, 400, [prompt]);
    expect(prompt.stood.at(-1)).toMatchObject({ near: true, pinned: false });
});

// Off screen every box is a nought, which is just where the edge is: a chat stepped away from drew all its titles.
it(`says nothing of a prompt in a chat that is not drawn`, async () => {
    const scroller = scrollerAt(0);
    const prompt = promptAt(scroller, { top: 0, mark: 0, bottom: 0 });
    pinPrompt(scroller, prompt);
    await settle();
    expect(prompt.stood).toEqual([]);
});

// A bubble that set off 6rem before the top would be found halfway there with nothing scrolled.
it(`says how much there is to scroll before the first prompt arrives, whatever has been scrolled, and one number for the rest`, async () => {
    const scroller = scrollerAt(100);
    scroller.scrollTop = 0;
    const first = promptAt(scroller, { top: 100, mark: 148, bottom: 900 });
    const later = promptAt(scroller, { top: 920, mark: 990, bottom: 2_000 });
    pinPrompt(scroller, first);
    pinPrompt(scroller, later);
    await settle();
    scrolledBy(scroller, 30, [first, later]);
    expect(first.stood.map(({ room }) => room)).toEqual([48, 48]);
    expect(later.stood.map(({ room }) => room)).toEqual([240, 240]);
});

// Every turn above the view has rolled up; a chat of a hundred would draw a hundred titles.
it(`titles a turn only while its answer is on screen or about to be`, async () => {
    const scroller = scrollerAt(100);
    const far = promptAt(scroller, { top: -3_000, mark: -2_900, bottom: -1_000 });
    const near = promptAt(scroller, { top: -900, mark: -800, bottom: 50 });
    pinPrompt(scroller, far);
    pinPrompt(scroller, near);
    await settle();
    expect([far.said.at(-1), near.said.at(-1)]).toEqual([false, true]);
});

it(`remeasures when the content grows, and lets go of everything with its last prompt`, async () => {
    const scroller = scrollerAt(100);
    const prompt = promptAt(scroller, { top: 300, mark: 370, bottom: 900 });
    const release = pinPrompt(scroller, prompt);
    await settle();

    prompt.box.mark = 50;
    resizes[0]!.callback([{ target: scroller.firstElementChild! }]);
    expect(prompt.said.at(-1)).toBe(true);

    release();
    expect({ intersection: intersections[0]!.observed.size, resize: resizes[0]!.observed.size }).toEqual({ intersection: 0, resize: 0 });
    const before = prompt.said.length;
    scroller.dispatchEvent(new Event(`scroll`));
    expect(prompt.said).toHaveLength(before);
});

// The bar over the transcript gives its line to a title (panel/line/barLine.ts).
it(`says how far below the edge the topmost prompt in view starts, until it is let go`, async () => {
    const scroller = scrollerAt(100);
    scroller.scrollTop = 0;
    const told: number[] = [];
    const release = watchLine(scroller, (top) => told.push(top));
    expect(told).toEqual([Number.POSITIVE_INFINITY]);

    const first = promptAt(scroller, { top: 144, mark: 200, bottom: 390 });
    const second = promptAt(scroller, { top: 400, mark: 456, bottom: 900 });
    pinPrompt(scroller, first);
    pinPrompt(scroller, second);
    await settle();
    // Nothing scrolled: a prompt there is where the transcript begins.
    expect(told.at(-1)).toBe(Number.POSITIVE_INFINITY);

    const by = (px: number): number => {
        scrolledBy(scroller, px, [first, second]);
        return told.at(-1)!;
    };
    expect(by(20)).toBe(24);
    // Setting off for the line, it has it: what else stands there is to be gone when it comes.
    expect(by(20)).toBe(4);
    expect(by(20)).toBe(0);
    expect(by(60)).toBe(0);
    // Its turn carried the first one off the top, and the next is on its way up.
    expect(by(175)).toBe(5);

    release();
    const before = told.length;
    by(40);
    expect(told).toHaveLength(before);
});
