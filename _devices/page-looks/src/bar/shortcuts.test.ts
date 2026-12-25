import { waitFor } from "@intentic/testing/bun";
import "@intentic/testing/dom";
import { type Bar, Shortcuts, shortcutsIn } from "./shortcuts.js";

const PAGE = `https://social.test/home`;
const FROM = `https://social.test/app/manifest.json`;
const of = (...shortcuts: readonly unknown[]) => shortcutsIn({ shortcuts }, FROM, PAGE);

it(`takes the names and addresses a site gives, the short name where there is one`, () => {
    expect(of({ name: `Write a new post`, short_name: `New post`, url: `/compose` }, { name: `Search`, url: `search?q=` })).toEqual([
        { label: `New post`, url: `https://social.test/compose` },
        { label: `Search`, url: `https://social.test/app/search?q=` },
    ]);
});

it(`opens nothing that is not the site's own, whatever its manifest says`, () => {
    expect(
        of(
            { name: `Elsewhere`, url: `https://other.test/` },
            { name: `Script`, url: `javascript:alert(1)` },
            { name: `App`, url: `intentic://shell` },
        ),
    ).toEqual([]);
});

it(`leaves out what has no name, no address or the same one twice, and stops at four`, () => {
    expect(of({ url: `/a` }, { name: `  `, url: `/a` }, { name: `x`.repeat(61), url: `/a` }, { name: `B` }, null, 3)).toEqual([]);
    const many = Array.from({ length: 6 }, (_, at) => ({ name: `Page ${at}`, url: `/${at}` }));
    expect(of(many[0], ...many).map(({ label }) => label)).toEqual([`Page 0`, `Page 1`, `Page 2`, `Page 3`]);
});

it.each([undefined, null, 4, `text`, {}, { shortcuts: {} }])(`has none of a manifest that names none: %p`, (manifest) => {
    expect(shortcutsIn(manifest, FROM, PAGE)).toEqual([]);
});

describe(`a page's own`, () => {
    afterEach(() => document.head.replaceChildren());
    const said = async (manifest: string | undefined): Promise<readonly Bar[]> => {
        const words: Bar[] = [];
        new Shortcuts(
            (word) => words.push(word),
            () => Promise.resolve(manifest),
        ).begin();
        await waitFor(() => expect(words).toHaveLength(1));
        return words;
    };

    it(`are said once its document is read`, async () => {
        document.head.innerHTML = `<link rel="manifest" href="/manifest.json">`;
        const [word] = await said(JSON.stringify({ shortcuts: [{ name: `Inbox`, url: `/inbox` }] }));
        expect(word?.items).toEqual([{ label: `Inbox`, url: new URL(`/inbox`, location.href).href }]);
        expect(word?.page).toBe(location.href);
    });

    it(`are none where it names no manifest, or one that is not to be had or read, which is said too`, async () => {
        expect((await said(`{}`))[0]?.items).toEqual([]);
        document.head.innerHTML = `<link rel="manifest" href="/manifest.json">`;
        expect((await said(undefined))[0]?.items).toEqual([]);
        expect((await said(`<!doctype html>`))[0]?.items).toEqual([]);
    });
});
