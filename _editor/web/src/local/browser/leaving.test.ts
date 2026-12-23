import "@intentic/testing/dom";
import { effectScope } from "vue";
import { isRushed, type Leaving, stays, useLeaving } from "./leaving";

const scope = effectScope();
const leaving = (): Leaving => {
    const made = scope.run(useLeaving);
    if (made === undefined) {
        throw new Error(`the scope is over`);
    }
    return made;
};

const element = (id: string, ...children: Element[]): HTMLElement => {
    const made = document.createElement(`div`);
    made.id = id;
    made.append(...children);
    return made;
};

/** What the browser says of `taken` as it goes. */
const taken = (gone: Element): MutationRecord[] => {
    const changes = new MutationObserver(() => {});
    changes.observe(document.body, { childList: true, subtree: true });
    gone.remove();
    const records = changes.takeRecords();
    changes.disconnect();
    return records;
};

const ids = (): readonly string[] => [...document.body.children].map(({ id }) => id);

afterEach(() => document.body.replaceChildren());

it(`keeps a card that closed where it was, for nobody to press, until the page is back under it`, async () => {
    const left = leaving();
    const card = element(`card`);
    const around = element(`around`, card);
    document.body.append(element(`app`), around, element(`after`));
    left.see([card]);
    left.hold(taken(around));
    expect(ids()).toEqual([`app`, `around`, `after`]);
    expect(around.hasAttribute(`inert`)).toBe(true);
    expect(around.style.zIndex).toBe(`0`);
    expect(around.getAttribute(`aria-hidden`)).toBe(`true`);
    expect([stays(card), stays(document.body)]).toEqual([false, true]);
    await left.release()();
    expect(ids()).toEqual([`app`, `after`]);
});

it(`leaves alone what was not over the page, what only moved, what faded out, and what closed since the page was sent for`, async () => {
    const left = leaving();
    const [card, other, moved, faded] = [element(`card`), element(`other`), element(`moved`), element(`faded`)];
    faded.style.opacity = `0.4`;
    document.body.append(card, other, moved, faded);
    left.see([card, moved, faded]);
    left.hold([...taken(other), ...taken(faded)]);
    const away = taken(moved);
    document.body.append(moved);
    left.hold(away);
    expect(ids()).toEqual([`card`, `moved`]);
    expect(moved.hasAttribute(`inert`)).toBe(false);
    const release = left.release();
    left.hold(taken(card));
    await release();
    expect(ids()).toEqual([`card`, `moved`]);
});

it(`stands a list as it was behind the shorter one it became, and nothing behind one that grew`, async () => {
    const left = leaving();
    const list = element(`list`, element(`one`), element(`two`));
    list.style.position = `absolute`;
    let height = 80;
    list.getBoundingClientRect = () => new DOMRect(0, 0, 200, height);
    document.body.append(list);
    left.see([list]);
    height = 120;
    left.hold([]);
    expect(document.body.children).toHaveLength(1);
    left.see([list]);
    height = 40;
    left.hold(taken(list.children[1] ?? list));
    const [behind, front] = document.body.children;
    expect(front).toBe(list);
    expect([behind?.children.length, behind?.id, behind?.querySelectorAll(`[id]`).length]).toEqual([2, ``, 0]);
    await left.release()();
    expect([...document.body.children]).toEqual([list]);
});

it(`takes a fade to its end at once, and leaves alone what goes round for ever`, () => {
    const finished: string[] = [];
    const animation = (name: string, endTime: number) => ({ effect: { getComputedTiming: () => ({ endTime }) }, finish: () => finished.push(name) });
    const card = Object.assign(element(`card`), {
        getAnimations: ({ subtree }: { subtree: boolean }) => [animation(`fade`, 120), ...(subtree ? [animation(`words`, 90), animation(`spinner`, Number.POSITIVE_INFINITY)] : [])],
    });
    expect([isRushed(card, { subtree: false }), isRushed(card, { subtree: true }), isRushed(element(`still`), { subtree: true })]).toEqual([true, true, false]);
    expect(finished).toEqual([`fade`, `fade`, `words`]);
});

it(`takes what it holds away with the browser's own page`, () => {
    const left = leaving();
    const card = element(`card`);
    document.body.append(card);
    left.see([card]);
    left.hold(taken(card));
    expect(ids()).toEqual([`card`]);
    scope.stop();
    expect(ids()).toEqual([]);
});
