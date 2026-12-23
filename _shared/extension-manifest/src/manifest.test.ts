import { ExtensionManifestSchema, extensionTitleOf } from "./manifest.js";

const base = { publisher: `acme`, name: `incidents`, version: `1.0.0`, engines: { intentic: `^2.0.0` } };

describe(`extensionTitleOf`, () => {
    it(`is the title an extension gives itself`, () => {
        expect(extensionTitleOf({ title: `Repository rules`, name: `github` })).toBe(`Repository rules`);
    });

    it.each([
        [`everyday-viewers`, `Everyday viewers`],
        [`tiny_clock`, `Tiny clock`],
        // A registry entry names the whole identity, and reads the same as the manifest it lists.
        [`acme.everyday-viewers`, `Everyday viewers`],
    ])(`reads %s in words when it gives none`, (name, title) => {
        expect(extensionTitleOf({ name })).toBe(title);
    });
});

describe(`the words an extension is listed under`, () => {
    it(`are optional, so a manifest written before them still parses`, () => {
        const { title, description } = ExtensionManifestSchema.parse(base);
        expect([title, description]).toEqual([undefined, undefined]);
    });

    it.each([
        [`a blank title`, { title: `` }],
        [`a title too long for a tile`, { title: `x`.repeat(61) }],
        [`a description longer than a sentence`, { description: `x`.repeat(201) }],
    ])(`refuse %s`, (_, words) => {
        expect(ExtensionManifestSchema.safeParse({ ...base, ...words }).success).toBe(false);
    });
});
