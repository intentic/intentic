// What the editor does with a guarded preview's ask for a pass: whose ask it takes (the tab's own frame, about the
// preview's own origin, in the guarded page's shape), which answer it follows, what `/preview-pass?url=` may name, and
// the window inside which a second ask means the browser did not keep the first pass.
import "@intentic/testing/dom";
import type { LocationQuery } from "vue-router";
import { forgetPass, passAskFrom, passedTooRecently, passLinkFor, passRequestOf, rememberPass } from "./previewPassRules";

const HOST = `preview-shop-0123456789ab.example.test`;
const PREVIEW = `https://${HOST}`;
// Any two message sources stand for the tab's own frame and some other window; a port is one.
const frame = new MessageChannel().port1;
const elsewhere = new MessageChannel().port1;
const ask = (href: unknown) => ({ intentic: `preview-pass`, href });

it(`takes a pass ask only from the tab's own frame, in the guarded page's shape`, () => {
    expect(passAskFrom({ source: frame, data: ask(`${PREVIEW}/cart?step=2`) }, frame, PREVIEW)).toBe(`${PREVIEW}/cart?step=2`);
    expect(passAskFrom({ source: elsewhere, data: ask(PREVIEW) }, frame, PREVIEW)).toBeUndefined();
    expect(passAskFrom({ source: null, data: ask(PREVIEW) }, null, PREVIEW)).toBeUndefined();
    expect(passAskFrom({ source: frame, data: ask(PREVIEW) }, frame, undefined)).toBeUndefined();
    for (const data of [ask(42), ask(``), { intentic: `preview-other`, href: PREVIEW }, `preview-pass`, null]) {
        expect(passAskFrom({ source: frame, data }, frame, PREVIEW)).toBeUndefined();
    }
});

// The frame may have been navigated anywhere; the editor acts for the preview's own name and no other.
it.each([`https://preview-other-0123456789ab.example.test/`, `https://evil.test/?to=${PREVIEW}`, `http://${HOST}/`, `${PREVIEW}:8443/`, `javascript:alert(1)`, `/relative`])(
    `neither asks for nor follows %s`,
    (href) => {
        expect(passAskFrom({ source: frame, data: ask(href) }, frame, PREVIEW)).toBeUndefined();
        expect(passLinkFor(href, `${PREVIEW}/cart`)).toBeUndefined();
    },
);

it(`follows the daemon's one-time link on the asked preview's origin, and never one unparseable address for another`, () => {
    const link = `${PREVIEW}/__intentic/preview-pass?ticket=t1&to=%2Fcart`;
    expect(passLinkFor(link, `${PREVIEW}/cart`)).toBe(link);
    expect(passLinkFor(`data:text/html,hi`, `javascript:alert(1)`)).toBeUndefined();
});

it.each<[string, LocationQuery, string | undefined]>([
    [`an address on a sandbox's name`, { url: `${PREVIEW}/cart?step=2` }, `0123456789ab`],
    [`one on the owner's own domain, with the sandbox beside it`, { url: `https://web.dev.acme.test/cart`, sandbox: `0123456789ab` }, `0123456789ab`],
    // A name that carries an id is believed over the one beside it.
    [`a sandbox's name beside another sandbox`, { url: `${PREVIEW}/`, sandbox: `ffffffffffff` }, `0123456789ab`],
    [`the owner's domain beside no sandbox id`, { url: `https://web.dev.acme.test/`, sandbox: `mine` }, undefined],
    [`the owner's domain beside two`, { url: `https://web.dev.acme.test/`, sandbox: [`0123456789ab`, `ffffffffffff`] }, undefined],
    [`no address`, {}, undefined],
    [`two addresses`, { url: [`${PREVIEW}/`, `${PREVIEW}/other`] }, undefined],
    [`a plain-http address`, { url: `http://${HOST}/` }, undefined],
    [`an unparseable address`, { url: `not an address` }, undefined],
    [`an address with no sandbox in it`, { url: `https://example.test/` }, undefined],
])(`reads whose preview /preview-pass names: %s`, (_what, query, sandboxId) => {
    expect(passRequestOf(query)?.sandboxId).toBe(sandboxId!);
});

it(`remembers a pass for the tab, per preview host, until it runs out or is forgotten`, () => {
    expect(passedTooRecently(HOST, 5_000)).toBe(false);
    rememberPass(HOST, 5_000);
    expect(passedTooRecently(HOST, 34_999)).toBe(true);
    expect(passedTooRecently(HOST, 35_000)).toBe(false);
    expect(passedTooRecently(`port-x7k2-0123456789ab.example.test`, 6_000)).toBe(false);
    forgetPass();
    expect(passedTooRecently(HOST, 6_000)).toBe(false);
});
