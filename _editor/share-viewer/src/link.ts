import { linkSecretFromText } from "@intentic/sandbox-contract/protocol/crypto/ishare";

// What the address bar holds: the share's id in the path, its key in the fragment. The fragment never leaves the
// browser (no request carries it), and the secret read from it is kept in memory only: nothing here writes it to
// storage, a cookie or a URL another request would carry.

export type LinkRead =
    | { readonly ok: true; readonly id: string; readonly secret: Uint8Array }
    // `incomplete`: the path names a share but the fragment is missing or not a key, which is what a link retyped
    // by hand or cut short by a mail client looks like. `not-a-link`: the path names no share at all.
    | { readonly ok: false; readonly reason: `incomplete` | `not-a-link`; readonly id?: string };

const PATH = /^\/s\/([A-Za-z0-9_-]{16,64})\/?$/u;

export const readLink = (location: { readonly pathname: string; readonly hash: string }): LinkRead => {
    const id = PATH.exec(location.pathname)?.[1];
    if (id === undefined) {
        return { ok: false, reason: `not-a-link` };
    }
    // A chat app that "helpfully" percent-encodes the fragment, or one that leaves a trailing dot from a sentence the
    // link ended, still holds the key; anything else is not one.
    const fragment = decodeFragment(location.hash).replace(/[.,;:!?)\]]+$/u, ``);
    const secret = linkSecretFromText(fragment);
    return secret === undefined ? { ok: false, reason: `incomplete`, id } : { ok: true, id, secret };
};

const decodeFragment = (hash: string): string => {
    const raw = hash.replace(/^#/u, ``);
    try {
        return decodeURIComponent(raw);
    } catch {
        // allow(silent-catch): a malformed escape is a fragment that is not a key, which the caller reports.
        return raw;
    }
};
