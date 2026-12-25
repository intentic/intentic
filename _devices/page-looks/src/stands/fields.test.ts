import "@intentic/testing/dom";
import { Typed } from "./fields.js";
import { foundAt, placeOf } from "./places.js";

const page = (html: string): void => {
    document.body.innerHTML = html;
};
const at = <Kind extends Element>(place: string): Kind => {
    const found = document.querySelector<Kind>(place);
    if (found === null) {
        throw new Error(`nothing at ${place}`);
    }
    return found;
};
const type = (typed: Typed, place: string, value: string): void => {
    const field = at<HTMLInputElement>(place);
    field.value = value;
    typed.changed(field);
};

describe(`where something is in a page`, () => {
    it(`is its own id, or its place under the nearest one that has one`, () => {
        page(`<form id="f"><p><input><input></p></form><section><textarea></textarea></section><i id="two"></i><i id="two"></i>`);
        const inputs = document.querySelectorAll(`input`);
        expect(placeOf(at(`form`))).toBe(`[id="f"]`);
        for (const element of [...inputs, at(`textarea`), ...document.querySelectorAll(`i`)]) {
            expect(foundAt(placeOf(element) ?? ``)).toBe(element);
        }
    });

    it(`is nothing in a shadow tree, and words of another make find nothing`, () => {
        page(`<div></div>`);
        const root = at(`div`).attachShadow({ mode: `open` });
        root.innerHTML = `<input>`;
        const inside = root.querySelector(`input`);
        expect(inside === null ? `` : placeOf(inside)).toBeUndefined();
        expect(foundAt(`:nonsense(`)).toBeUndefined();
    });
});

describe(`what a reader typed and has not sent`, () => {
    it(`is kept of what they changed alone, and typed again in a page made anew`, () => {
        const html = `<form><input name="a"><input name="b" value="theirs"><textarea></textarea>
            <input type="checkbox"><select><option>1<option>2</select></form>`;
        page(html);
        const typed = new Typed();
        at<HTMLInputElement>(`[name=b]`).value = `the page's own doing`;
        type(typed, `[name=a]`, `Dear all`);
        type(typed, `textarea`, `two\nlines`);
        at<HTMLInputElement>(`[type=checkbox]`).checked = true;
        typed.changed(at(`[type=checkbox]`));
        at<HTMLSelectElement>(`select`).selectedIndex = 1;
        typed.changed(at(`select`));
        const { fields, isHeld } = typed.read();
        expect(isHeld).toBe(false);
        expect(fields.map(({ value }) => value)).toEqual([`Dear all`, `two\nlines`, true, [1]]);

        page(html);
        const heard: string[] = [];
        at(`form`).addEventListener(`input`, (event) => heard.push((event.target as Element).localName));
        const again = new Typed();
        expect(fields.every((field) => again.put(field))).toBe(true);
        expect(at<HTMLInputElement>(`[name=a]`).value).toBe(`Dear all`);
        expect(at<HTMLInputElement>(`[name=b]`).value).toBe(`theirs`);
        expect(at<HTMLInputElement>(`[type=checkbox]`).checked).toBe(true);
        expect(at<HTMLSelectElement>(`select`).selectedIndex).toBe(1);
        expect(heard).toEqual([`input`, `textarea`, `input`, `select`]);
        // Unsent still, so the page is not let go of the next time either.
        expect(again.read().fields).toEqual(fields);
    });

    it.each([
        [`a password`, `<input type="password">`, `hunter2`],
        [`a password the page shows`, `<input autocomplete="current-password">`, `hunter2`],
        [`a code from a message`, `<input autocomplete="section-a one-time-code">`, `123456`],
        [`a card's number by its field`, `<input name="cardNumber">`, `1`],
        [`a card's number by itself`, `<input name="field7">`, `4111 1111 1111 1111`],
        [`a password's field by its name`, `<input id="login-passwd">`, `hunter2`],
    ])(`%s is never kept, and holds the page`, (_what, html, value) => {
        page(html);
        const typed = new Typed();
        type(typed, `input`, value);
        expect(typed.read()).toEqual({ fields: [], isHeld: true });
        type(typed, `input`, ``);
        expect(typed.read()).toEqual({ fields: [], isHeld: false });
    });

    it(`knows a password's field after the page has shown what is in it`, () => {
        page(`<input type="password">`);
        const typed = new Typed();
        typed.entered(at(`input`));
        at(`input`).setAttribute(`type`, `text`);
        type(typed, `input`, `hunter2`);
        expect(typed.read()).toEqual({ fields: [], isHeld: true });
    });

    it(`a rich text holds the page until it is empty again`, () => {
        page(`<div contenteditable="true"><p>Hello</p></div>`);
        const typed = new Typed();
        typed.changed(at(`p`));
        expect(typed.read().isHeld).toBe(true);
        at(`p`).textContent = ``;
        typed.changed(at(`p`));
        expect(typed.read().isHeld).toBe(false);
    });

    it(`goes with the form that was sent, and with a field the page took away`, () => {
        page(`<form><input name="a"></form><input name="b"><input name="c">`);
        const typed = new Typed();
        for (const name of [`a`, `b`, `c`]) {
            type(typed, `[name=${name}]`, name);
        }
        typed.sent(at(`form`));
        at(`[name=b]`).remove();
        expect(typed.read().fields.map(({ value }) => value)).toEqual([`c`]);
    });

    it(`is not typed over what has been put there since, nor into a field that has become a secret's`, () => {
        page(`<input name="a"><input name="b" type="password">`);
        const typed = new Typed();
        at<HTMLInputElement>(`[name=a]`).value = `newer`;
        expect(typed.put({ at: `[name="a"]`, value: `older` })).toBe(true);
        expect(typed.put({ at: `[name="b"]`, value: `older` })).toBe(true);
        expect(at<HTMLInputElement>(`[name=a]`).value).toBe(`newer`);
        expect(at<HTMLInputElement>(`[name=b]`).value).toBe(``);
        expect(typed.put({ at: `[name="gone"]`, value: `older` })).toBe(false);
    });

    it(`is not kept where it is longer than a session file should be`, () => {
        page(`<textarea></textarea>`);
        const typed = new Typed();
        type(typed, `textarea`, `x`.repeat(200_001));
        expect(typed.read()).toEqual({ fields: [], isHeld: true });
    });
});
