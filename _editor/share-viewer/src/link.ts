import { linkSecretFromText } from "@intentic/sandbox-contract/protocol/crypto/ishare";

// What the address bar holds: the share's id in the path, its key in the fragment. The fragment never leaves the
// browser (no request carries it), and the secret read from it is kept in memory only: nothing here writes it to
// storage, a cookie or a URL another request would carry. After the key a link may name one message of a conversation
// (`#<key>/12`), which the address bar is handed and never given.

export type LinkRead =
    | { readonly ok: true; readonly id: string; readonly secret: Uint8Array; readonly place?: number }
    // `incomplete`: the path names a share but the fragment is missing or not a key, which is what a link retyped
    // by hand or cut short by a mail client looks like. `not-a-link`: the path names no share at all.
    | { readonly ok: false; readonly reason: `incomplete` | `not-a-link`; readonly id?: string };

// Counted from 1.
const PLACE = /^[1-9]\d{0,5}$/u;
const PATH = /^\/s\/([A-Za-z0-9_-]{16,64})\/?$/u;

export const readLink = (location: { readonly pathname: string; readonly hash: string }): LinkRead => {
    const id = PATH.exec(location.pathname)?.[1];
    if (id === undefined) {
        return { ok: false, reason: `not-a-link` };
    }
    // A chat app that "helpfully" percent-encodes the fragment, or one that leaves a trailing dot from a sentence the
    // link ended, still holds the key; anything else is not one.
    const fragment = decodeFragment(location.hash).replace(/[.,;:!?)\]]+$/u, ``);
    const [key = ``, named = ``] = fragment.split(`/`);
    const secret = linkSecretFromText(key);
    if (secret === undefined) {
        return { ok: false, reason: `incomplete`, id };
    }
    return PLACE.test(named) ? { ok: true, id, secret, place: Number(named) } : { ok: true, id, secret };
};

/** The same link, pointing at one message of the conversation it opens. */
export const linkToPlace = (location: { readonly href: string }, place: number): string => {
    const url = new URL(location.href);
    url.hash = `${url.hash.slice(1).split(`/`)[0] ?? ``}/${place}`;
    return url.href;
};

const decodeFragment = (hash: string): string => {
    const raw = hash.replace(/^#/u, ``);
    try {
        return decodeURIComponent(raw);
    } catch {
        // a malformed escape is a fragment that is not a key, which the caller reports.
        return raw;
    }
};
