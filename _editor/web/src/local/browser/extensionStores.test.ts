import { extensionAt, reachWords } from "./extensionStores";

const ID = `ddkjiahejlhfcafbddmgiahcphecmpfh`;

describe(`an extension's page in a store with no button that works here`, () => {
    it.each([
        [`https://chromewebstore.google.com/detail/ublock-origin-lite/${ID}`, { store: `chrome`, id: ID }],
        [`https://chromewebstore.google.com/detail/${ID}?hl=pl`, { store: `chrome`, id: ID }],
        [`https://chromewebstore.google.com/detail/ublock-origin-lite/${ID}/reviews`, { store: `chrome`, id: ID }],
        [`https://microsoftedge.microsoft.com/addons/detail/ublock-origin/${ID}`, { store: `edge`, id: ID }],
        [`https://chromewebstore.google.com/category/extensions`, undefined],
        [`https://chromewebstore.google.com.evil.test/detail/x/${ID}`, undefined],
        [`http://chromewebstore.google.com/detail/x/${ID}`, undefined],
        [undefined, undefined],
    ])(`%s`, (url, found) => {
        expect(extensionAt(url, true)).toEqual(found as never);
    });

    it(`is Edge's always, and Chrome's only once its page has said so`, () => {
        expect(extensionAt(`https://chromewebstore.google.com/detail/ublock-origin-lite/${ID}`)).toBe(undefined);
        expect(extensionAt(`https://microsoftedge.microsoft.com/addons/detail/ublock-origin/${ID}`)).toEqual({ store: `edge`, id: ID });
    });
});

describe(`what an extension reaches`, () => {
    it(`says every site once, and not the ones it also names`, () => {
        expect(reachWords({ everySite: true, sites: [], uses: [`history`, `tabs`, `nativeMessaging`] })).toHaveLength(3);
    });

    it(`names a few sites and counts the rest`, () => {
        const [line] = reachWords({ everySite: false, sites: [`a.test`, `b.test`, `c.test`, `d.test`, `e.test`], uses: [] });
        expect(line).toContain(`a.test, b.test, c.test, +2`);
    });

    it(`has nothing to say of one that reaches nothing, or of a use it does not know`, () => {
        expect(reachWords({ everySite: false, sites: [], uses: [`alarms`] })).toEqual([]);
    });
});
