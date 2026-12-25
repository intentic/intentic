import { walkLines } from "./historyKeys";

// A row that opens, a module under it, and its two files, as the panel draws them.
const list = (): { readonly at: (index: number) => HTMLElement; readonly pressed: string[]; readonly key: (name: string) => void } => {
    document.body.innerHTML = `<div id="list">
        <button data-line aria-expanded="true">row</button>
        <button data-line aria-expanded="false">module</button>
        <button data-line="file">one</button>
        <button data-line="file">two</button>
    </div>`;
    const box = document.querySelector<HTMLElement>(`#list`)!;
    const lines = [...box.querySelectorAll<HTMLElement>(`[data-line]`)];
    const pressed: string[] = [];
    for (const line of lines) {
        line.addEventListener(`click`, () => pressed.push(line.textContent));
    }
    box.addEventListener(`keydown`, walkLines);
    return {
        at: (index) => lines[index]!,
        pressed,
        key: (name) => void document.activeElement?.dispatchEvent(new KeyboardEvent(`keydown`, { key: name, bubbles: true, cancelable: true })),
    };
};

test(`down steps line by line, opening the files it reaches and nothing else, and stops at the last`, () => {
    const { at, pressed, key } = list();
    at(0).focus();
    key(`ArrowDown`);
    expect(document.activeElement).toBe(at(1));
    expect(pressed).toEqual([]);

    key(`ArrowDown`);
    key(`ArrowDown`);
    key(`ArrowDown`);
    expect(document.activeElement).toBe(at(3));
    expect(pressed).toEqual([`one`, `two`]);
});

test(`right opens a shut line and left shuts an open one`, () => {
    const { at, pressed, key } = list();
    at(0).focus();
    key(`ArrowRight`);
    key(`ArrowLeft`);
    at(1).focus();
    key(`ArrowLeft`);
    key(`ArrowRight`);
    expect(pressed).toEqual([`row`, `module`]);
});
