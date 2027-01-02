import { bytesToBase64Url, newLinkSecret } from "@intentic/sandbox-contract/protocol/crypto/ishare";
import { linkToPlace, readLink } from "./link";

// What the address bar holds when a link is opened, including the ways a mail or chat app mangles one on the way.

const id = `AbCdEfGhIjKlMnOpQrStUv`;
const secret = newLinkSecret();
const key = bytesToBase64Url(secret);

it(`reads the share's id from the path and its key from the fragment`, () => {
    expect(readLink({ pathname: `/s/${id}`, hash: `#${key}` })).toEqual({ ok: true, id, secret });
});

it(`calls a link without its key, or with a key cut short, incomplete`, () => {
    expect(readLink({ pathname: `/s/${id}`, hash: `` })).toEqual({ ok: false, reason: `incomplete`, id });
    expect(readLink({ pathname: `/s/${id}`, hash: `#` })).toEqual({ ok: false, reason: `incomplete`, id });
    expect(readLink({ pathname: `/s/${id}`, hash: `#${key.slice(0, 30)}` })).toEqual({ ok: false, reason: `incomplete`, id });
    expect(readLink({ pathname: `/s/${id}`, hash: `#${key}%` })).toEqual({ ok: false, reason: `incomplete`, id });
});

it(`still reads a key that ended a sentence, or that an app percent-encoded`, () => {
    expect(readLink({ pathname: `/s/${id}`, hash: `#${key}.` })).toEqual({ ok: true, id, secret });
    expect(readLink({ pathname: `/s/${id}/`, hash: `#${key})` })).toEqual({ ok: true, id, secret });
    expect(readLink({ pathname: `/s/${id}`, hash: `#${encodeURIComponent(key)}` })).toEqual({ ok: true, id, secret });
});

it(`does not take an address that names no share for a link`, () => {
    expect(readLink({ pathname: `/`, hash: `#${key}` })).toEqual({ ok: false, reason: `not-a-link` });
    expect(readLink({ pathname: `/s/short`, hash: `#${key}` })).toEqual({ ok: false, reason: `not-a-link` });
    expect(readLink({ pathname: `/s/${id}/extra`, hash: `#${key}` })).toEqual({ ok: false, reason: `not-a-link` });
});

it(`reads which message a link points at, and points one at another`, () => {
    const at = (hash: string) => readLink({ pathname: `/s/${id}`, hash });
    expect(at(`#${key}/12`)).toEqual({ ok: true, id, secret, place: 12 });
    expect(at(`#${key}/12.`)).toEqual({ ok: true, id, secret, place: 12 });
    expect(at(`#${encodeURIComponent(`${key}/12`)}`)).toEqual({ ok: true, id, secret, place: 12 });
    // A place that is not one still opens the conversation.
    expect(at(`#${key}/0`)).toEqual({ ok: true, id, secret });
    expect(at(`#${key}/end`)).toEqual({ ok: true, id, secret });
    expect(linkToPlace({ href: `https://share.test/s/${id}#${key}` }, 3)).toBe(`https://share.test/s/${id}#${key}/3`);
    expect(linkToPlace({ href: `https://share.test/s/${id}#${key}/12` }, 3)).toBe(`https://share.test/s/${id}#${key}/3`);
});
