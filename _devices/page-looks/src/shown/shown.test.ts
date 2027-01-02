import "@intentic/testing/dom";
import { watchShown } from "./shown.js";

// Whether a password can be read on a page, as the page is changed.

const later = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

const field = (type: string, more: Record<string, string> = {}): HTMLInputElement => {
    const made = document.createElement(`input`);
    made.type = type;
    for (const [name, value] of Object.entries(more)) {
        made.setAttribute(name, value);
    }
    return made;
};

let visibility: DocumentVisibilityState = `visible`;
Object.defineProperty(document, `visibilityState`, { configurable: true, get: () => visibility });
const turns = (to: DocumentVisibilityState): void => {
    visibility = to;
    document.dispatchEvent(new Event(`visibilitychange`));
};

const said: boolean[] = [];
const again = watchShown(document, (shown) => said.push(shown));
beforeEach(async () => {
    document.body.replaceChildren();
    await later();
    said.length = 0;
});

test("a password is read from when its field shows it until it hides it again", async () => {
    const password = field(`password`);
    document.body.append(password, field(`text`));
    password.type = `text`;
    await later();
    password.type = `password`;
    await later();
    expect(said).toEqual([true, false]);
});

test("a form that goes takes the password it showed with it", async () => {
    const form = document.createElement(`form`);
    form.append(field(`password`));
    document.body.append(form);
    form.querySelector(`input`)?.setAttribute(`type`, `text`);
    await later();
    form.remove();
    await later();
    expect(said).toEqual([true, false]);
});

test("an ordinary field that changes its kind is none, nor is one a site only keeps the browser's suggestions from", async () => {
    const search = field(`search`, { autocomplete: `new-password` });
    document.body.append(search);
    search.type = `text`;
    search.click();
    await later();
    expect(said).toEqual([]);
});

test("another field put in the place of the first at a press is seen, and so is what a page of Intentic's says", async () => {
    const shows = document.createElement(`button`);
    document.body.append(field(`password`, { autocomplete: `current-password` }), shows);
    shows.addEventListener(`click`, () => document.querySelector(`input`)?.replaceWith(field(`text`, { autocomplete: `current-password` })));
    shows.click();
    await later();
    document.body.replaceChildren();
    await later();
    document.documentElement.toggleAttribute(`data-shows-secret`, true);
    await later();
    document.documentElement.toggleAttribute(`data-shows-secret`, false);
    await later();
    expect(said).toEqual([true, false, true, false]);
});

test("a tab nobody sees and a page that is left show nothing, and an ear that came late hears how it stands", async () => {
    const password = field(`password`);
    document.body.append(password);
    password.type = `text`;
    await later();
    turns(`hidden`);
    turns(`visible`);
    window.dispatchEvent(new Event(`pagehide`));
    window.dispatchEvent(new Event(`pageshow`));
    again();
    expect(said).toEqual([true, false, true, false, true, true]);
});
