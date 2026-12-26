// Pins which of the page's three screens a phone is on for an address, and the name each one gives the bar over it.
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import { ref } from "vue";
import { paneScroll, usePhoneScreens } from "./phoneScreens";

const SSH: CapabilityCatalogEntry = { id: `ssh`, name: `SSH`, kind: `ssh`, category: `servers`, description: `A server.`, fields: [] };

const page = (at: { mobile?: boolean; tile?: string; known?: boolean; scope?: string; reading?: boolean; connections?: boolean }) => {
    const { screen, title } = usePhoneScreens({
        mobile: ref(at.mobile ?? true),
        tile: ref(at.tile ?? ``),
        selected: ref(at.tile !== undefined && at.known !== false ? SSH : undefined),
        scope: ref(at.scope ?? ``),
        reading: ref(at.reading ?? false),
        showingConnections: ref(at.connections ?? false),
    });
    return [screen.value, title.value];
};

describe(`the Connections page on a phone`, () => {
    it(`opens on what is connected when the address names it, before the read lands and after`, () => {
        expect(page({ scope: `connected`, reading: true })).toEqual([`list`, `Connections`]);
        expect(page({ connections: true })).toEqual([`list`, `Connections`]);
    });

    it(`opens the catalog when no slice or a catalog slice is named, before the read lands and after`, () => {
        expect(page({ reading: true })).toEqual([`catalog`, `Add a connection`]);
        expect(page({ scope: `all`, reading: true })).toEqual([`catalog`, `Add a connection`]);
        expect(page({ scope: `all` })).toEqual([`catalog`, `Add a connection`]);
        expect(page({})).toEqual([`catalog`, `Add a connection`]);
    });

    it(`heads an entry by its own name, and by nothing while the name is not known`, () => {
        expect(page({ tile: `ssh`, connections: true })).toEqual([`entry`, `SSH`]);
        expect(page({ tile: `ssh`, known: false })).toEqual([`entry`, ``]);
    });

    it(`leaves a desktop its rail, and the panes their own scroll`, () => {
        expect(page({ mobile: false, tile: `ssh` })).toEqual([undefined, `Connections`]);
        expect(paneScroll(false)).toContain(`overflow-y-auto`);
        expect(paneScroll(true)).toBe(``);
    });
});
