import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";

// The phone's share sheet for a link: its browser's own (`navigator.share`), the way an app names where a WebView has none,
// and nothing on a desktop. Which screen this is is read as the kit loads, so each case loads it afresh.
const load = async (phone: boolean) => {
    stubGlobal(`matchMedia`, (query: string) => ({ matches: phone, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
    jest.resetModules();
    return import("@intentic/ui");
};

afterEach(() => {
    unstubAllGlobals();
    Reflect.deleteProperty(navigator, `share`);
});

const browserShares = () => {
    const share = jest.fn(async () => undefined);
    Object.defineProperty(navigator, `share`, { configurable: true, value: share });
    return share;
};

it(`opens a phone browser's own sheet, with the address as its owner reads it`, async () => {
    const share = browserShares();
    const { provideShownAddress, useAddressShare } = await load(true);
    provideShownAddress((url) => url.replace(`sbx.example`, `shop.example`));
    useAddressShare().value?.({ url: `https://port-a.sbx.example/`, title: `web` });
    expect(share).toHaveBeenCalledWith({ url: `https://port-a.shop.example/`, title: `web` });
});

it(`goes the app's way in a WebView, which has none of its own, and nowhere without one`, async () => {
    const { provideAddressShare, useAddressShare } = await load(true);
    expect(useAddressShare().value).toBeUndefined();
    const hand = jest.fn();
    provideAddressShare(hand);
    useAddressShare().value?.({ url: `https://a.example/`, title: `web` });
    expect(hand).toHaveBeenCalledWith({ url: `https://a.example/`, title: `web` });
});

it(`is not offered on a desktop, whose browser may have a sheet too`, async () => {
    browserShares();
    const { useAddressShare } = await load(false);
    expect(useAddressShare().value).toBeUndefined();
});
