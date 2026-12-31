// The plate goes from the row it was on to the one picked, once, by the row it goes to; and stays put for less motion and for
// a list redrawn rather than picked in.
import "@intentic/testing/dom";
import { usePlateGlide } from "@intentic/ui/motion";
import { effectScope, shallowRef } from "vue";

const ON = `ui-row-select-on`;
let glides: { readonly row: string; readonly from: unknown; readonly pseudo: unknown }[] = [];
let scope = effectScope();
let rows: HTMLElement[] = [];
const frame = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 40));

beforeEach(async () => {
    glides = [];
    rows = [`first`, `second`, `third`].map((id, index) => {
        const row = document.createElement(`div`);
        row.id = id;
        row.getBoundingClientRect = () => new DOMRect(0, index * 30, 100, 30);
        Object.assign(row, {
            animate: (frames: Keyframe[], { pseudoElement }: { pseudoElement: string }) => {
                glides.push({ row: id, from: frames[0]?.[`transform`], pseudo: pseudoElement });
                return { finished: new Promise(() => undefined), cancel: () => undefined };
            },
        });
        return row;
    });
    const list = document.createElement(`div`);
    list.append(...rows);
    document.body.append(list);
    rows[0]?.classList.add(ON);
    scope = effectScope();
    scope.run(() => usePlateGlide(shallowRef(list)));
    await frame();
});
afterEach(() => {
    scope.stop();
    document.body.innerHTML = ``;
});

it(`glides from the row it was on to the one picked`, async () => {
    rows[0]?.classList.remove(ON);
    rows[2]?.classList.add(ON);
    await frame();
    expect(glides).toEqual([{ row: `third`, from: `translate(0px, -60px) scale(1, 1)`, pseudo: `::before` }]);
});

it(`stays put where a row only gains it`, async () => {
    rows[1]?.classList.add(ON);
    await frame();
    expect(glides).toEqual([]);
});

it(`is over with the list it is of`, async () => {
    scope.stop();
    rows[0]?.classList.remove(ON);
    rows[1]?.classList.add(ON);
    await frame();
    expect(glides).toEqual([]);
});
