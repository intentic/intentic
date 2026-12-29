// jsdom: what a page reloading by itself would throw away is what somebody typed into it, told from the fields that are
// drawn with text already in them and from the few whose text is kept.
import "@intentic/testing/dom";
import { holdsTypedWords } from "./typedFields";

const field = (html: string): HTMLInputElement | HTMLTextAreaElement => {
    document.body.innerHTML = html;
    return document.body.querySelector<HTMLInputElement | HTMLTextAreaElement>(`input, textarea`)!;
};
const type = (into: HTMLInputElement | HTMLTextAreaElement, text: string): void => {
    into.value = text;
    into.dispatchEvent(new Event(`input`, { bubbles: true }));
};

it(`holds what was typed until it is cleared or its form is gone, and never what the page filled in itself`, () => {
    const name = field(`<input value="Ada">`);
    expect(holdsTypedWords()).toBe(false);
    type(name, `Ada L`);
    expect(holdsTypedWords()).toBe(true);
    type(name, ``);
    expect(holdsTypedWords()).toBe(false);
    type(name, `Ada L`);
    name.remove();
    expect(holdsTypedWords()).toBe(false);
});

it.each([
    [`the composer, whose draft is kept`, `<textarea name="draft"></textarea>`, false],
    [`a filter`, `<input role="searchbox">`, false],
    [`the code editor, whose buffers are kept`, `<div class="monaco-editor"><textarea></textarea></div>`, false],
    [`a terminal's keyboard`, `<div class="xterm"><textarea></textarea></div>`, false],
    [`a switch, which holds no words`, `<input type="checkbox">`, false],
    [`a comment being written`, `<textarea></textarea>`, true],
])(`%s`, (_what, html, held) => {
    type(field(html), `words`);
    expect(holdsTypedWords()).toBe(held);
});
