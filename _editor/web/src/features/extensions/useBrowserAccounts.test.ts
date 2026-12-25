import type { CapabilityStatus, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { browserAccountOf } from "./useBrowserAccounts";

// What an account is called beside its own name, and what it waits for when it cannot act: facts read off the card and
// the daemon's status, wherever an account is listed.

const capability = (id: string, config: Record<string, string>, status: CapabilityStatus = { state: `active` }, kind = `browser`): CapabilitySummary =>
    ({ id, kind, status, config, secrets: [] }) as unknown as CapabilitySummary;
const REDDIT = { name: `Reddit`, logo: `reddit` } as never;

it(`names a site of its own card by the card, and one without by its address`, () => {
    expect(browserAccountOf(capability(`reddit`, { platform: `reddit` }), REDDIT)).toMatchObject({ site: `Reddit`, logo: `reddit` });
    expect(browserAccountOf(capability(`stripe-ops`, { platform: `website`, homeUrl: `https://www.dashboard.stripe.com/x` }), undefined).site).toBe(
        `dashboard.stripe.com`,
    );
    // An address that is not one names nothing, so the card's slug is what is left.
    expect(browserAccountOf(capability(`shop`, { platform: `website`, homeUrl: `not an address` }), undefined).site).toBe(`website`);
});

it(`says beside a name only what the name leaves out`, () => {
    // Its own name says the site, so only whose it is is added.
    expect(browserAccountOf(capability(`reddit-work`, { platform: `reddit`, username: `acme` }), REDDIT).detail).toBe(`acme`);
    expect(browserAccountOf(capability(`linkedin`, { platform: `website`, homeUrl: `https://www.linkedin.com/feed/` }), undefined).detail).toBeUndefined();
    // Nothing in the name points at the site, so it is said, with whose it is after it.
    expect(browserAccountOf(capability(`acme-main`, { platform: `reddit`, username: `acme_shop` }), REDDIT).detail).toBe(`Reddit · acme_shop`);
});

it(`tells a sign-in apart from a browser the image lacks and a browser of the owner's own`, () => {
    const pending = (detail: string): CapabilityStatus => ({ state: `pending`, detail });
    const step = (status: CapabilityStatus, kind?: string): string | undefined =>
        browserAccountOf(capability(`reddit`, { platform: `reddit` }, status, kind), REDDIT).step;

    expect(step(pending(`sign in once in its browser`))).toBe(`sign-in`);
    expect(step(pending(`rebuild the sandbox to install the browser`))).toBe(`rebuild`);
    expect(step(pending(`click Connect and install the extension in that browser`), `webext`)).toBe(`pair`);
    expect(step(pending(`not open right now`), `webext`)).toBe(`away`);
});
