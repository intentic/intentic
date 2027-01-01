import "@intentic/testing/dom";
import { registerDesktopCatalog } from "../../../i18n";
import { example, GOLDEN } from "../golden.testing";
import { bedOf, dpisOf, fileName, howFor, howOn, whereOf } from "./scannerCard";

const office = example(GOLDEN.scanner);
const glass = example(office.sources);
const A4 = `iso_a4_210x297mm`;
const LETTER = `na_letter_8.5x11in`;

beforeAll(registerDesktopCatalog);

it(`offers the few resolutions worth choosing between, and the nearest to the usual one where it has none of them`, () => {
    expect(dpisOf({ ...glass, dpis: [50, 75, 100, 150, 200, 240, 300, 400, 600, 1200, 2400, 4800] })).toEqual([75, 150, 300, 600, 1200]);
    expect(dpisOf({ ...glass, dpis: [100, 200, 400] })).toEqual([400]);
    expect(dpisOf({ ...glass, dpis: [200] })).toEqual([200]);
    expect(dpisOf({ ...glass, dpis: [2400, 4800] })).toEqual([2400]);
});

it(`scans from where the paper is, in colour at 300 dpi, on the scanner's first paper`, () => {
    expect(howFor(office)).toEqual({ source: `feeder`, color: true, dpi: 300, paper: A4 });
    expect(howFor({ ...office, source: `glass` }).source).toBe(`glass`);
    const grayOnly = { ...office, source: `glass` as const, sources: [{ ...glass, color: false, dpis: [200] }] };
    expect(howFor(grayOnly)).toEqual({ source: `glass`, color: false, dpi: 200, paper: A4 });
});

it(`keeps what was chosen when the paper moves, as far as the other place has it`, () => {
    const chosen = { source: `feeder`, color: false, dpi: 75, paper: LETTER } as const;
    expect(howOn(office, `glass`, chosen)).toEqual({ ...chosen, source: `glass` });
    // Only the feeder takes paper this long.
    expect(howOn(office, `glass`, { ...chosen, paper: `na_legal_8.5x14in` }).paper).toBe(A4);
    expect(bedOf(office, `both-sides`)).toBeUndefined();
});

it(`says where a scanner is, with an address where that tells two of a kind apart`, () => {
    expect(example(GOLDEN.nearbyScanners).scanners.map(whereOf)).toEqual([`USB`, `USB`, `Network · 192.168.1.40`]);
});

it(`names a file by when it was scanned, in a way that sorts and that every disk takes`, () => {
    expect(fileName(new Date(2027, 0, 2, 9, 5))).toBe(`Scan 2027-01-02 09.05`);
});
