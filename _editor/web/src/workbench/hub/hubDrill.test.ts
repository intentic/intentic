import { hubDrills, hubNamedSection, hubSectionParam } from "./hubDrill";

// The decisions that turn a hub's rail into a phone's index and pages: whether it drills at all, which section an address
// names, and what address each row then names.

describe(`hubDrills`, () => {
    it(`drills on a phone with more than one section to index`, () => {
        expect(hubDrills(true, false, 2)).toBe(true);
    });

    it(`keeps the desktop's rail and section switcher everywhere else`, () => {
        expect(hubDrills(false, false, 12)).toBe(false);
    });

    // A guest's hub root is a path the shell fence sends it home from, so an index there would be a page it is bounced off.
    it(`does not drill for a reader who may not stand on the root`, () => {
        expect(hubDrills(true, true, 12)).toBe(false);
    });

    it(`does not drill a hub of one section, which has no index worth a page`, () => {
        expect(hubDrills(true, false, 1)).toBe(false);
    });
});

describe(`hubNamedSection`, () => {
    it(`names none on the hub's bare address, which is the index on a phone`, () => {
        expect(hubNamedSection(undefined, ``, `overview`)).toBeUndefined();
        expect(hubNamedSection(``, `#`, `overview`)).toBeUndefined();
    });

    it(`names the default section where the bare address points at something on it`, () => {
        expect(hubNamedSection(undefined, `#sandbox-update-action`, `overview`)).toBe(`overview`);
    });

    it(`names the section in the address, whatever it points at there`, () => {
        expect(hubNamedSection(`environment`, `#sandbox-rebuild`, `overview`)).toBe(`environment`);
    });
});

describe(`hubSectionParam`, () => {
    it(`leaves the default section on the param-less address where that address shows it`, () => {
        expect(hubSectionParam(`overview`, `overview`, false)).toBeUndefined();
    });

    // Drilled, the param-less address is the index: a default row without its own name would link back to the list.
    it(`names the default section where the param-less address is something else`, () => {
        expect(hubSectionParam(`overview`, `overview`, true)).toBe(`overview`);
    });

    it(`names every other section either way`, () => {
        expect(hubSectionParam(`access`, `overview`, false)).toBe(`access`);
        expect(hubSectionParam(`access`, `overview`, true)).toBe(`access`);
    });
});
