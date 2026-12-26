import { extensionAt, reachWords } from "./extensionStores";

const ID = `ddkjiahejlhfcafbddmgiahcphecmpfh`;

it.each<[string | undefined, ReturnType<typeof extensionAt>]>([
    [`https://chromewebstore.google.com/detail/ublock-origin-lite/${ID}/reviews`, { store: `chrome`, id: ID }],
    [`https://chromewebstore.google.com/detail/${ID}?hl=pl`, { store: `chrome`, id: ID }],
    [`https://microsoftedge.microsoft.com/addons/detail/ublock-origin/${ID}`, { store: `edge`, id: ID }],
    [`https://chromewebstore.google.com/category/extensions`, undefined],
    [`https://chromewebstore.google.com.evil.test/detail/x/${ID}`, undefined],
    [`http://chromewebstore.google.com/detail/x/${ID}`, undefined],
    [undefined, undefined],
])(`finds the extension a store's page is about: %s`, (url, found) => {
    expect(extensionAt(url, true)).toEqual(found);
    // Chrome's page has a button that works, unless it has said it does not; Edge's never has.
    expect(extensionAt(url)).toEqual(found?.store === `edge` ? found : undefined);
});

it(`says all an extension reaches, a line each, counting the sites it does not name`, () => {
    expect(reachWords({ everySite: true, sites: [], uses: [`history`, `tabs`, `nativeMessaging`, `alarms`] })).toHaveLength(3);
    expect(reachWords({ everySite: false, sites: [`a.test`, `b.test`, `c.test`, `d.test`, `e.test`], uses: [] })[0]).toContain(
        `a.test, b.test, c.test, +2`,
    );
});
