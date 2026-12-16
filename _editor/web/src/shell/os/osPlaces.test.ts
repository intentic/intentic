import { type PlaceCall, placesFit, tilesIn } from "./osPlaces";

/* Which sandboxes stand on the bar and which go behind its overflow. */

const quiet = (id: string): PlaceCall => ({ id, waiting: 0, working: 0 });
const roster = (count: number): PlaceCall[] => Array.from({ length: count }, (_, index) => quiet(`s${index + 1}`));

describe(`placesFit`, () => {
    it(`shows every one, and hides none, while all of them fit without the overflow's press`, () => {
        expect(placesFit(roster(5), 5, 4, undefined)).toEqual({ shown: [`s1`, `s2`, `s3`, `s4`, `s5`], hidden: [] });
    });

    it(`keeps the first nine in order once they do not, the rest behind the press`, () => {
        const fit = placesFit(roster(14), 12, 9, undefined);
        expect(fit.shown).toEqual([`s1`, `s2`, `s3`, `s4`, `s5`, `s6`, `s7`, `s8`, `s9`]);
        expect(fit.hidden).toEqual([`s10`, `s11`, `s12`, `s13`, `s14`]);
    });

    it(`brings one past the ninth forward when it waits on the reader, in its own place among the others`, () => {
        const places = roster(14).map((place) => (place.id === `s12` ? { ...place, waiting: 2 } : place));
        const fit = placesFit(places, 12, 10, undefined);
        expect(fit.shown).toEqual([`s1`, `s2`, `s3`, `s4`, `s5`, `s6`, `s7`, `s8`, `s9`, `s12`]);
        expect(fit.hidden).toEqual([`s10`, `s11`, `s13`, `s14`]);
    });

    it(`puts away the last of the nine before a sandbox that waits, on a screen too narrow for both`, () => {
        const places = roster(14).map((place) => (place.id === `s12` ? { ...place, waiting: 1 } : place));
        const fit = placesFit(places, 8, 6, undefined);
        expect(fit.shown).toEqual([`s1`, `s2`, `s3`, `s4`, `s5`, `s12`]);
    });

    it(`always keeps the place the screen is in, however far down the roster`, () => {
        const fit = placesFit(roster(14), 6, 4, `s14`);
        expect(fit.shown).toEqual([`s1`, `s2`, `s3`, `s14`]);
        expect(fit.hidden).not.toContain(`s14`);
    });

    it(`ranks working ones after the nine, and before the quiet rest`, () => {
        const places = roster(14).map((place) => (place.id === `s13` ? { ...place, working: 1 } : place));
        const fit = placesFit(places, 12, 10, undefined);
        expect(fit.shown).toContain(`s13`);
        expect(fit.shown).not.toContain(`s10`);
        expect(placesFit(places, 12, 9, undefined).shown).not.toContain(`s13`);
    });

    it(`keeps nothing on the bar when no tile fits beside the press`, () => {
        expect(placesFit(roster(3), 0, 0, undefined)).toEqual({ shown: [], hidden: [`s1`, `s2`, `s3`] });
    });
});

describe(`tilesIn`, () => {
    it(`counts whole tiles after what always stands there, never fewer than none`, () => {
        expect(tilesIn(300, 60, 28)).toBe(8);
        expect(tilesIn(40, 60, 28)).toBe(0);
        expect(tilesIn(300, 60, 0)).toBe(0);
    });
});
