import { documentTypeOf, OFFICE_FORMATS, READ_ONLY_IN_BROWSER } from "./formats.js";
import { manifest } from "./manifest.js";

describe(`office formats`, () => {
    it(`claims in the manifest exactly the formats the table knows an editor for`, () => {
        const claimed = manifest.contributes?.viewers?.find((viewer) => viewer.id === `office`)?.extensions ?? [];
        expect([...claimed].toSorted()).toEqual(Object.values(OFFICE_FORMATS).flat().toSorted());
    });

    it(`opens view-only in the browser only formats the table claims`, () => {
        expect(READ_ONLY_IN_BROWSER.every((extension) => documentTypeOf(extension) !== undefined)).toBe(true);
    });

});
