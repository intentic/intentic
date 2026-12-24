import { type LaneContent, phoneLanes } from "../phoneLanes";

const LANES = [`attention`, `active`, `finished`] as const;
const AT_REST = { first: false, dragging: false, filtering: false };

it.each<[string, Partial<Record<(typeof LANES)[number], LaneContent>>, Partial<typeof AT_REST>, readonly (typeof LANES)[number][]]>([
    [`only the lanes with rows in them`, { attention: `rows`, finished: `rows` }, {}, [`attention`, `finished`]],
    [`Finished's header while it is the only way to the archive`, { active: `rows`, finished: `header` }, {}, [`active`, `finished`]],
    [`every lane on a first run`, {}, { first: true }, LANES],
    [`every lane while a card is dragged, each a place to drop it`, { active: `rows` }, { dragging: true }, LANES],
    [`every lane of a board with nothing on it`, {}, {}, LANES],
    [`none when a query matched nothing`, {}, { filtering: true }, []],
])(`draws %s on a phone`, (_what, holding, over, drawn) => {
    expect(phoneLanes(LANES, (lane) => holding[lane] ?? `empty`, { ...AT_REST, ...over })).toEqual(drawn);
});
