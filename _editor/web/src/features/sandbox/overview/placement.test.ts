import { placementKind, slugFromDaemonUrl } from "./placement";

it.each([
    { row: { hosted: { region: `fra` }, owner: false }, kind: `cloud` },
    { row: { hosted: null, owner: false }, kind: `shared` },
    { row: { hosted: null, owner: true }, kind: `own` },
    { row: { hosted: undefined, owner: true }, kind: `own` },
    { row: { hosted: null, owner: true, device: `ada-laptop` }, kind: `device` },
    { row: { hosted: null, owner: true, onThisComputer: true }, kind: `device` },
    // A probe that came back negative proves nothing: an address on this very machine can be unreachable from the browser.
    { row: { hosted: null, owner: true, onThisComputer: false }, kind: `own` },
])(`places $row as $kind`, ({ row, kind }) => {
    expect(placementKind(row)).toBe(kind);
});

it(`reads the container's slug off the daemon's own hostname, and none off an address that is not one`, () => {
    expect([`https://sunny-otter.intentic.dev`, null, `not a url`].map(slugFromDaemonUrl)).toEqual([`sunny-otter`, undefined, undefined]);
});
