import "@intentic/testing/dom";
import { nextTick } from "vue";
import { STATE_DIR } from "@intentic/constants";
import { mounting } from "../../../../testing/mounting";
import { type ChatShot, shotKey } from "./shots";

// What the tile cache answers per path: a URL, `{ url: undefined }` for nothing there, unset for still on its way.
const tiles = new Map<string, { url: string | undefined }>();
const tileAsks: string[] = [];
jest.doMock("../../../../models/workspace/home/thumbnails", () => ({
    picture: (_agent: string | undefined, path: string, size: string) => {
        if (size === `view`) {
            return undefined;
        }
        tileAsks.push(path);
        return tiles.get(path);
    },
}));

// What each picture was judged (shotLook.ts) by path: undefined while that is coming, an ordinary picture where unset.
const judged = new Map<string, { plain: boolean; print: string | undefined; gone?: true } | undefined>();
jest.doMock("./shotLooks", () => ({
    shotLook: (_agent: string | undefined, path: string) => (judged.has(path) ? judged.get(path) : { plain: false, print: path }),
}));

// The viewport is the observer's to judge, which jsdom has none of: each case says when its strip comes near.
const nearing: (() => void)[] = [];
jest.doMock("../../../../models/workspace/home/nearViewport", () => ({
    whenNear: (_el: Element, near: () => void) => nearing.push(near),
    stopWaiting: () => {},
}));
const comeNear = async (): Promise<void> => {
    for (const near of nearing.splice(0)) {
        near();
    }
    await nextTick();
};

const { default: ChatTurnShots } = await import("./ChatTurnShots.vue");
const { checkoutPictures } = await import("./checkoutPictures");

const shotsOf = (...names: string[]): ChatShot[] =>
    names.map((name, index) => {
        const path = `${STATE_DIR}/records/artifacts/browser/${name}.png`;
        return { key: shotKey(`s${index}`, path), path, toolId: `s${index}`, turnId: 1 };
    });

const mount = mounting();
const view = jest.fn<(shot: ChatShot) => void>();
const reveal = jest.fn<(shown: boolean) => void>();
const strip = (shots: readonly ChatShot[], revealed = false): HTMLElement =>
    mount(ChatTurnShots, { shots, pictures: checkoutPictures(() => undefined), revealed, onView: view, onReveal: reveal });
const tilesOf = (element: HTMLElement): HTMLButtonElement[] => [...element.querySelectorAll<HTMLButtonElement>(`.grid button`)];
const namesOf = (element: HTMLElement): (string | null)[] => tilesOf(element).map((tile) => tile.getAttribute(`aria-label`));

beforeEach(() => {
    view.mockClear();
    reveal.mockClear();
    judged.clear();
    tiles.clear();
    tileAsks.length = 0;
    nearing.length = 0;
});

it(`opens the picture a tile shows, and past four counts the rest on the first, which opens the turn's first`, () => {
    const shots = shotsOf(`a`, `b`, `c`, `d`, `e`, `f`);
    const element = strip(shots);
    expect(namesOf(element)).toEqual([`Open all 6 pictures`, `Open d`, `Open e`, `Open f`]);
    // The counted tile stands for itself and the two before it.
    expect(tilesOf(element)[0]!.textContent?.trim()).toBe(`+3`);
    tilesOf(element)[0]!.click();
    tilesOf(element)[1]!.click();
    expect(view.mock.calls).toEqual([[shots[0]!], [shots[3]!]]);
});

// A chat opens on its newest turn, whose pictures come first; a blank tile drawn and then pulled once judged would flash.
it(`asks for no picture before the strip nears the viewport and that picture is judged, and says when one is gone`, async () => {
    const shots = shotsOf(`expired`, `coming`, `unjudged`);
    tiles.set(shots[0]!.path, { url: undefined });
    judged.set(shots[2]!.path, undefined);
    const element = strip(shots);
    expect(tileAsks).toEqual([]);
    await comeNear();
    expect(tileAsks).toEqual([shots[0]!.path, shots[1]!.path]);
    expect(tilesOf(element).map((tile) => tile.textContent?.trim())).toEqual([`No longer available`, ``, ``]);
});

it(`shows a tile bigger while the pointer rests on it, and drops the look on leave or press`, async () => {
    const shots = shotsOf(`a`, `b`);
    for (const shot of shots) {
        tiles.set(shot.path, { url: `blob:${shot.path}` });
    }
    const [, second] = tilesOf(strip(shots));
    await comeNear();
    const looks = (): (string | null)[] => [...document.body.querySelectorAll(`.fixed img`)].map((image) => image.getAttribute(`src`));
    second!.dispatchEvent(new Event(`pointerenter`));
    await nextTick();
    expect(looks()).toEqual([`blob:${shots[1]!.path}`]);
    second!.dispatchEvent(new Event(`pointerleave`));
    await nextTick();
    expect(looks()).toEqual([]);
    second!.dispatchEvent(new Event(`pointerenter`));
    second!.click();
    await nextTick();
    expect(looks()).toEqual([]);
});

it(`sets blank and repeated pictures aside behind a line that shows and hides them`, async () => {
    const shots = shotsOf(`blank`, `page`, `again`);
    judged.set(shots[0]!.path, { plain: true, print: `white` });
    judged.set(shots[1]!.path, { plain: false, print: `same` });
    judged.set(shots[2]!.path, { plain: false, print: `same` });
    const folded = strip(shots);
    const shown = strip(shots, true);
    await comeNear();
    expect(namesOf(folded)).toEqual([`Open page`]);
    expect(namesOf(shown)).toEqual([`Open blank`, `Open page`, `Open again`]);
    folded.querySelector<HTMLButtonElement>(`p button`)!.click();
    shown.querySelector<HTMLButtonElement>(`p button`)!.click();
    expect(reveal.mock.calls).toEqual([[true], [false]]);
});

// rabbit-4zw7 (2026-12-26): a finished turn ended on "+9" over four tiles of "No longer available".
it(`gives a picture whose file is gone no tile, revealed or not, and draws no strip of nothing else`, async () => {
    const shots = shotsOf(`a`, `b`, `c`, `d`, `e`, `f`);
    const gone = { plain: false, print: undefined, gone: true } as const;
    for (const shot of shots.slice(0, 5)) {
        judged.set(shot.path, gone);
    }
    const [some, all, none] = [strip(shots), strip(shots, true), strip(shots.slice(0, 5))];
    await comeNear();
    const drawnIn = (element: HTMLElement): boolean => element.querySelector<HTMLElement>(`section`)!.style.display !== `none`;
    expect([namesOf(some), namesOf(all), namesOf(none)]).toEqual([[`Open f`], [`Open f`], []]);
    expect([some, all, none].map(drawnIn)).toEqual([true, true, false]);
});
