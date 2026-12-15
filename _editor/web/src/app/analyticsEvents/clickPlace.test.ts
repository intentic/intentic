import { placeOf, stampPlace } from "./clickPlace";

// What eventPrivacy.ts hands on: a chain whose region and tile are already the product's words, a masked one stars.
const chain = (...elements: string[]): string => elements.join(`;`);
const autocapture = (elementsChain: string) => ({ uuid: `u`, event: `$autocapture`, properties: { $elements_chain: elementsChain, $pathname: `/s/:sandbox/agents` } });

describe(`where a click was`, () => {
    it(`names the innermost region around the clicked element, and the rail tile it was`, () => {
        const clicked = chain(
            `a.icon-rail-tile:attr__data-tile="approvals"nth-child="3"nth-of-type="1"`,
            `div:nth-child="1"nth-of-type="1"`,
            `nav.icon-rail:attr__data-area="rail"nth-child="1"nth-of-type="1"`,
        );
        expect(placeOf(clicked)).toEqual({ area: `rail`, tile: `approvals` });
        expect(placeOf(chain(`button:nth-child="1"nth-of-type="1"`, `div.chat-panel:attr__data-area="chat"`, `div.side-panel:attr__data-area="side-panel"`))).toEqual({
            area: `chat`,
        });
    });

    it(`names nothing a mask has starred, and nothing where no region is marked`, () => {
        expect(placeOf(chain(`div:attr__data-area="********"`, `main:attr__data-area="main"`))).toEqual({});
        expect(placeOf(chain(`a:attr__data-tile="*********"`))).toEqual({});
        expect(placeOf(chain(`button:attr__title="Save"text="Save"`))).toEqual({});
        // A value that only reads like the attribute, inside an element's text, is not one.
        expect(placeOf(chain(`button:text="attr__data-area=\\"rail\\""`))).toEqual({});
    });

    it(`stamps the place on the event beside what it already carried`, () => {
        const sent = stampPlace(autocapture(chain(`a:attr__data-tile="extension"`, `nav:attr__data-area="rail"`)));
        expect(sent?.properties).toEqual({
            $elements_chain: chain(`a:attr__data-tile="extension"`, `nav:attr__data-area="rail"`),
            $pathname: `/s/:sandbox/agents`,
            area: `rail`,
            tile: `extension`,
        });
    });

    it(`leaves an event with no clicked element, or no place in it, as it came`, () => {
        const pageview = { uuid: `p`, event: `$pageview`, properties: { $pathname: `/` } };
        expect(stampPlace(pageview)).toBe(pageview);
        const plain = autocapture(`button:nth-child="1"`);
        expect(stampPlace(plain)).toBe(plain);
        expect(stampPlace(null)).toBeNull();
    });
});
