import "@intentic/testing/dom";
import { cameBy, outermost } from "./came.js";

const made = (id: string, ...inside: (Node | string)[]): HTMLElement => {
    const one = document.createElement(`div`);
    one.id = id;
    one.append(...inside);
    return one;
};
const named = (nodes: readonly Node[]): string[] => nodes.map((node) => (node instanceof Element ? node.id : `"${node.textContent}"`));

describe(`what came to a page`, () => {
    let list: HTMLElement;
    let other: HTMLElement;
    /** What is said to have come by all that `change` does before anybody looks. */
    const came = (change: () => void, isEach = false): string[] => {
        const watcher = new MutationObserver(() => {});
        watcher.observe(document, { childList: true, subtree: true });
        change();
        const moves = watcher.takeRecords();
        watcher.disconnect();
        return named(cameBy(moves, isEach));
    };
    beforeEach(() => {
        list = made(`list`, made(`old`));
        other = made(`other`);
        document.body.replaceChildren(list, other);
    });

    it(`is the outermost of what was put together on the page, however it was`, () => {
        const inOut = (): void => {
            const [row, cell] = [made(`row`), made(`cell`)];
            list.append(row);
            row.append(cell);
            cell.append(`words`);
            cell.append(made(`deep`));
            list.append(made(`next`), `after`);
        };
        expect(came(inOut)).toEqual([`row`, `next`, `"after"`]);
        const later = made(`later`);
        const outIn = (): void => {
            list.append(later);
            later.append(made(`x`));
            other.append(made(`round`));
            document.querySelector(`#round`)?.append(later);
        };
        expect(came(outIn)).toEqual([`round`]);
    });

    it(`is nothing that went again`, () => {
        expect(
            came(() => {
                for (const time of [`1`, `2`, `3`]) {
                    list.innerHTML = `<div id="a${time}"></div><div id="b${time}"></div>`;
                }
                other.append(made(`gone`));
                other.lastElementChild?.remove();
            }),
        ).toEqual([`a3`, `b3`]);
    });

    it(`is told of where it was put last, though what it came with is gone or stands elsewhere`, () => {
        const [round, inner, kept, also] = [made(`round`), made(`inner`), made(`kept`), made(`also`)];
        round.append(inner);
        expect(
            came(() => {
                list.replaceChildren(round);
                inner.append(kept);
                list.replaceChildren(also);
                other.append(kept);
            }),
        ).toEqual([`also`, `kept`]);
        expect(
            came(() => {
                list.replaceChildren(round);
                inner.append(made(`in what went`));
                round.remove();
            }),
        ).toEqual([`in what went`]);
    });

    it(`is each thing put into something that came along, where that is asked for`, () => {
        const [round, inner] = [made(`round`), made(`inner`)];
        round.append(inner);
        const change = (): void => {
            list.append(round);
            inner.append(made(`moved`));
        };
        expect(came(change)).toEqual([`round`]);
        round.remove();
        inner.replaceChildren();
        expect(came(change, true)).toEqual([`round`, `moved`]);
    });

    it(`is looked through once, though it came in more than one go`, () => {
        const [row, cell, gone] = [made(`row`), made(`cell`), made(`gone`)];
        list.append(row);
        row.append(made(`between`, cell));
        const text = document.createTextNode(`words`);
        other.append(text);
        expect(named(outermost(new Set([cell, row, gone, text])))).toEqual([`row`, `"words"`]);
    });
});
