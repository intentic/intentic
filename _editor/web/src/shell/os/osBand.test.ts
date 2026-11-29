import { type BandEdges, bandRooms } from "./osBand";

// The bar: 30px tall, from the rail's edge (50) to the screen's (1440).
const band: BandEdges = { top: 0, bottom: 30, left: 50, right: 1440 };

interface Row {
    readonly name: string;
    readonly edges: BandEdges;
    /** The surface this row stands at the top of, by name. */
    readonly inside: string | null;
}
const row = (name: string, top: number, left = 50, right = 1000, inside: string | null = null): Row => ({
    name,
    edges: { top, bottom: top + 36, left, right },
    inside,
});
const rooms = (rows: readonly Row[], held = new Map<Row, number>()): Record<string, number> =>
    Object.fromEntries(
        [
            ...bandRooms(
                rows,
                (box) => box.edges,
                band,
                held,
                (outer, inner) => inner.inside === outer.name,
            ),
        ].map(([box, room]) => [box.name, room]),
    );

describe(`bandRooms`, () => {
    it(`gives each column's top row the bar's height, and a page starting a padding down only what the bar still covers`, () => {
        expect(rooms([row(`board`, 0), row(`chat`, 0, 1000, 1440), row(`page`, 24, 320)])).toEqual({ board: 30, chat: 30, page: 6 });
    });

    it(`leaves a row below the band, beside the bar or out of sight alone`, () => {
        const hidden: Row = { name: `hidden`, edges: { top: 0, bottom: 0, left: 0, right: 0 }, inside: null };
        expect(rooms([row(`lower`, 30), row(`rail`, 0, 0, 50), hidden])).toEqual({});
    });

    it(`keeps what a row gave while it is scrolled up past the bar, and never measures a share from there`, () => {
        const page = row(`page`, -200, 320);
        expect(rooms([page], new Map([[page, 6]]))).toEqual({ page: 6 });
        expect(rooms([page])).toEqual({});
    });

    it(`gives nothing for a surface whose own top row already gives room`, () => {
        expect(rooms([row(`panel`, 0, 1000, 1440), row(`tabs`, 0, 1000, 1440, `panel`)])).toEqual({ tabs: 30 });
    });
});
