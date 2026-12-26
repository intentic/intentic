// Which element a name means, on plain markup: the whole name before a longer one, what is on top before what is behind
// it, and a refusal that says what there is instead of a guess.
import "@intentic/testing/dom";
import { elementNamed, whereabouts } from "./agentNames";

// jsdom draws nothing: every element gets a box, and its words are its text, which is what innerText is once drawn.
beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, `innerText`, {
        configurable: true,
        get(this: HTMLElement) {
            return this.textContent;
        },
    });
    Object.defineProperty(Element.prototype, `getClientRects`, { configurable: true, value: () => [new DOMRect(0, 0, 10, 10)] });
});

const draw = (html: string): void => {
    document.body.innerHTML = html;
};
const idOf = (element: Element): string => element.id;

it("takes the whole name before a longer one holding its words, case and accents aside", () => {
    draw(`<button id="a">Add account group</button><button id="b"><svg></svg> Add account</button><button id="c">Accounting</button>`);
    expect(idOf(elementNamed(`add account`, `press`))).toBe(`b`);
    expect(idOf(elementNamed(`group`, `press`))).toBe(`a`);
    // Words, not letters: "account" is not in "Accounting".
    expect(() => elementNamed(`count`, `press`)).toThrow(`nothing on screen is named "count"`);
});

it("refuses a name several answer to, unless one is in the open dialog or a number says which", () => {
    draw(`<button id="page">Save</button><button id="other">Save</button>`);
    expect(() => elementNamed(`Save`, `press`)).toThrow(`names 2 things on screen: #1 button "Save", #2 button "Save"`);
    expect(idOf(elementNamed(`Save #2`, `press`))).toBe(`other`);
    expect(() => elementNamed(`Save #3`, `press`)).toThrow(`names 2 on screen, so there is no #3`);

    draw(`<button id="page">Save</button><div role="dialog" aria-label="Rename"><button id="dialog">Save</button></div>`);
    expect(idOf(elementNamed(`Save`, `press`))).toBe(`dialog`);
});

it("names what is close when nothing answers, and all there is when nothing is close", () => {
    draw(`<button>Add account</button><button>Add a role</button><button>Close</button>`);
    expect(() => elementNamed(`Add accont`, `press`)).toThrow(`there is: "Add account", "Add a role"`);
    expect(() => elementNamed(`Publish`, `press`)).toThrow(`there is: "Add account", "Add a role", "Close"`);
});

it("finds a field by its label or what it says while empty, and never a button of that name", () => {
    draw(
        `<button>Name</button><label for="n">Name</label><input id="n"><input id="s" placeholder="Search settings"><input type="checkbox" aria-label="Search settings">`,
    );
    expect(idOf(elementNamed(`Name`, `field`))).toBe(`n`);
    expect(idOf(elementNamed(`search settings`, `field`))).toBe(`s`);
});

it("finds a region by its label or its first heading, words in it by the region around them, and a selector as written", () => {
    draw(`<main id="main"><section id="roles"><h2>Your roles</h2><section id="inner"><h2>Access</h2></section><p>Two of four</p></section></main>`);
    expect(idOf(elementNamed(`Your roles`, `region`))).toBe(`roles`);
    expect(idOf(elementNamed(`Access`, `region`))).toBe(`inner`);
    expect(idOf(elementNamed(`Two of four`, `region`))).toBe(`roles`);
    expect(idOf(elementNamed(`main section #2`, `region`))).toBe(`inner`);
    expect(() => elementNamed(`.gone`, `region`)).toThrow(`nothing on screen matches .gone`);
});

it("leaves out what is hidden or behind an open dialog", () => {
    draw(`<div aria-hidden="true"><button>Save</button></div><div inert><button>Save</button></div><button id="here">Save</button>`);
    expect(idOf(elementNamed(`Save`, `press`))).toBe(`here`);
});

it("says where something without a name is by what is around it", () => {
    draw(`<section aria-label="Speaks through"><button id="x"><svg></svg></button></section>`);
    expect(whereabouts(document.querySelector(`#x`)!)).toBe(`button in Speaks through`);
});
