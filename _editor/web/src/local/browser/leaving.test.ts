import "@intentic/testing/dom";
import { effectScope } from "vue";
import { stays, useLeaving } from "./leaving";

let scope = effectScope();
beforeEach(() => {
    scope = effectScope();
});
afterEach(() => {
    scope.stop();
    document.body.replaceChildren();
});

const element = (id: string, ...children: Element[]): HTMLElement => {
    const made = document.createElement(`div`);
    made.id = id;
    made.append(...children);
    return made;
};

/** What the browser says of `gone` as it goes. */
const taken = (gone: Element): MutationRecord[] => {
    const changes = new MutationObserver(() => {});
    changes.observe(document.body, { childList: true, subtree: true });
    gone.remove();
    const records = changes.takeRecords();
    changes.disconnect();
    return records;
};
const ids = (): readonly string[] => [...document.body.children].map(({ id }) => id);

it(`keeps a card that closed where it was, for nobody to press, until the page is back under it`, async () => {
    const left = scope.run(useLeaving)!;
    const card = element(`card`);
    const around = element(`around`, card);
    document.body.append(element(`app`), around, element(`after`));
    left.see([card]);
    left.hold(taken(around));
    expect(ids()).toEqual([`app`, `around`, `after`]);
    expect(around.hasAttribute(`inert`)).toBe(true);
    expect([stays(card), stays(document.body)]).toEqual([false, true]);
    await left.release()();
    expect(ids()).toEqual([`app`, `after`]);
});

it(`leaves alone what was not over the page, what only moved, what faded out, and what closed since the page was sent for`, async () => {
    const left = scope.run(useLeaving)!;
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
    // What it still holds goes with the browser's own page.
    scope.stop();
    expect(ids()).toEqual([`moved`]);
});
