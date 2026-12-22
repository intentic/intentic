import type { AuthorHeads, KeySetState, RangesIn } from "@intentic/network-protocol";
import { holderAt } from "../authors.js";
import type { Candidate, RankDeps } from "./holders.js";
import { rankForRead, shownOnly } from "./rank.js";

/* RANKING THE HOLDERS OF AN AUTHOR (rank.ts): every holder is measured against the highest counts this node was shown,
   verified, never against a max a holder only names. */

const AUTHOR = `ia${`a`.repeat(52)}`;
const KEY = `ik${`c`.repeat(52)}`;
const headsOf = (max: number, held: RangesIn): AuthorHeads => ({ author: AUTHOR, keys: [{ key: KEY, max, held: held.map(([start, end]): [number, number] => [start, end]) }] });
const state: KeySetState = {
    author: AUTHOR,
    keys: new Map([[KEY, { id: KEY, key: { hsig: `hsig`, hkem: `hkem` }, added: { at: `2026-12-06T00:00:00.000Z`, statement: `` }, path: [] }]]),
    flagged: new Set(),
    counts: new Map(),
};

describe(`ranking an author's holders for a read`, () => {
    it(`measures every holder against the maxima shown here, never one a holder only names`, async () => {
        // This node holds the key's counts 1 to 57, each verified. One holder claims the same; one names a max far beyond
        // anything shown while holding less; one says it holds more than was shown.
        const shown = headsOf(57, [[1, 57]]);
        const claims = new Map([
            [`honest.test`, headsOf(57, [[1, 57]])],
            [`inflated.test`, headsOf(10 ** 15, [[1, 40]])],
            [`more.test`, headsOf(80, [[1, 80]])],
        ]);
        // No candidate carries a signed claim, so nothing is spot-checked: nothing is accepted or recorded.
        const refused = (): never => {
            throw new Error(`nothing is spot-checked here`);
        };
        const deps: RankDeps = {
            node: { heads: () => shown, accept: refused, acceptHusk: refused },
            roles: { failed: () => new Set<string>(), recordCheck: refused },
            net: { get: async (host: string) => ({ status: 200, body: { heads: [claims.get(host) ?? headsOf(0, [])] } }) },
            now: () => 0,
        };
        const candidates = [...claims.keys()].map((host): Candidate => ({ holder: holderAt(host), role: `own` }));
        const ranked = await rankForRead(deps, AUTHOR, state, candidates, new AbortController().signal);
        expect(ranked.order.map((holder) => holder.host)).toEqual([`more.test`, `honest.test`, `inflated.test`]);
        expect(ranked.views.map((view) => [view.url, view.held, view.known])).toEqual([
            [holderAt(`more.test`).url, 80, 80],
            [holderAt(`honest.test`).url, 57, 57],
            [holderAt(`inflated.test`).url, 40, 57],
        ]);
        // What the heads doors answered is handed on as they answered it.
        expect(ranked.heads.get(holderAt(`inflated.test`).url)).toEqual(claims.get(`inflated.test`));
    });

    it(`cuts a claimed max to what was shown, or to the last count the claim holds when that is higher`, () => {
        const shown = headsOf(57, [[1, 57]]);
        expect(shownOnly(headsOf(10 ** 15, [[1, 40]]), shown)).toEqual(headsOf(57, [[1, 40]]));
        expect(shownOnly(headsOf(90, [[1, 80]]), shown)).toEqual(headsOf(80, [[1, 80]]));
        expect(shownOnly(headsOf(30, [[1, 30]]), shown)).toEqual(headsOf(30, [[1, 30]]));
        expect(shownOnly(headsOf(10, [[1, 5]]), headsOf(0, []))).toEqual(headsOf(5, [[1, 5]]));
    });
});
