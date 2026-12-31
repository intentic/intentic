import type { PageName, RouteRead } from "../../lib/routes/links";
import { type Boxes, planMoves, type Way, wayOf } from "./turnMoves";

type At = RouteRead & { readonly name?: unknown };
const inside = (name: PageName, params: Record<string, string> = {}, sandbox = `box-1`): At => ({ meta: { frame: `inside`, page: name }, params: { sandbox, ...params } });
const home: At = { name: `home`, meta: { frame: `home` }, params: { sandbox: `box-1` } };

it.each<[string, At, At, Way | undefined]>([
    [`the board to the assistant`, inside(`agents`), inside(`assistant`), `to-assistant`],
    [`the assistant to the board`, inside(`assistant`), inside(`agents`), `from-assistant`],
    [`one section to another`, inside(`agents`), inside(`workspace`), `page`],
    [`one agent's page to another's`, inside(`agents`, { id: `a` }), inside(`agents`, { id: `b` }), undefined],
    [`one extension's view to another's`, inside(`extension`, { ext: `kb` }), inside(`extension`, { ext: `voice` }), `page`],
    [`a sandbox to another, which arrives behind its gate`, inside(`agents`), inside(`assistant`, {}, `box-2`), undefined],
    [`a sandbox to Home, where the rail unrolls`, inside(`agents`), home, undefined],
])(`turns the page from %s`, (_name, from, to, way) => {
    expect(wayOf(to, from)).toBe(way);
});

const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });
// The chat's column at the right edge of a 1000-wide window with its narrow box in it, and the assistant's wide one.
const BESIDE: Boxes = new Map([
    [`turn-chat`, box(700, 0, 300, 600)],
    [`turn-composer`, box(710, 500, 280, 90)],
    [`turn-words`, box(711, 501, 278, 40)],
    [`turn-send`, box(920, 550, 60, 30)],
]);
const ALONE: Boxes = new Map([
    [`turn-composer`, box(200, 300, 600, 100)],
    [`turn-words`, box(201, 301, 598, 50)],
    [`turn-send`, box(760, 360, 30, 30)],
    [`turn-mic`, box(720, 360, 30, 30)],
]);
const ends = (was: Boxes, is: Boxes, name: string) => {
    const frames = planMoves(was, is).find((move) => move.name === name)?.frames ?? [];
    return [frames[0], frames.at(-1)].map((at) => [at?.[`transform`], at?.[`opacity`]]);
};

it(`carries the box to write in from the one place to the other, and only its frame changes size`, () => {
    expect(ends(BESIDE, ALONE, `turn-composer`)).toEqual([
        [`translate(710px, 500px) scale(${280 / 600}, ${90 / 100})`, 1],
        [`translate(200px, 300px) scale(1, 1)`, 1],
    ]);
    expect(ends(BESIDE, ALONE, `turn-words`)).toEqual([
        [`translate(711px, 501px) scale(1, 1)`, 1],
        [`translate(201px, 301px) scale(1, 1)`, 1],
    ]);
});

it(`keeps a press that is wider on one page to the edge of the box it stands on`, () => {
    // 980 is where its right edge was.
    expect(ends(BESIDE, ALONE, `turn-send`)[0]).toEqual([`translate(950px, 550px) scale(1, 1)`, 1]);
    expect(ends(ALONE, BESIDE, `turn-send`)[0]).toEqual([`translate(730px, 360px) scale(1, 1)`, 1]);
});

it(`brings what only one box has in and out at its own corner of the other`, () => {
    // As far from the narrow box's right and bottom edges as it is from the wide one's.
    const [seat, there] = [`translate(910px, 550px) scale(1, 1)`, `translate(720px, 360px) scale(1, 1)`];
    expect(ends(BESIDE, ALONE, `turn-mic`)).toEqual([
        [seat, 0],
        [there, 1],
    ]);
    expect(ends(ALONE, BESIDE, `turn-mic`)).toEqual([
        [there, 1],
        [seat, 0],
    ]);
});

it(`takes the chat's column out by the edge it stands on, with a box that has nowhere to go`, () => {
    expect(ends(BESIDE, new Map(), `turn-chat`)).toEqual([
        [`translate(700px, 0px) scale(1, 1)`, 1],
        [`translate(1000px, 0px) scale(1, 1)`, 1],
    ]);
    expect(ends(BESIDE, new Map(), `turn-composer`)[1]).toEqual([`translate(1010px, 500px) scale(1, 1)`, 1]);
});

it(`fades the box where it stands when the chat is folded away`, () => {
    expect(ends(new Map(), ALONE, `turn-composer`)).toEqual([
        [`translate(200px, 300px) scale(1, 1)`, 0],
        [`translate(200px, 300px) scale(1, 1)`, 1],
    ]);
});
