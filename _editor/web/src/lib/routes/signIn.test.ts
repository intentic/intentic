// Where a sign-in goes, and where it comes back to: one decision on behalf of every guarded route.
// Fails invisibly if wrong — the user ends up signed in, just not on the page they wanted.
import { returnPath, signInAt } from "./signIn";

// The desktop app's state and challenge tie the sign-in back to its deep link, so they survive untouched, as a purchase does.
it.each([`/sandbox/usage?tab=accounts`, `/start/hosted?tier=standard&new=1&utm_source=pricing`, `/desktop-auth?state=nonce&challenge=chal`])(
    `carries %s through the sign-in and back`,
    (page) => {
        expect(signInAt(page)).toEqual({ path: `/login`, query: { returnTo: page } });
        expect(returnPath(page)).toBe(page);
    },
);

// Pointing the login page at itself would loop.
it.each([`/`, `/login`])(`names no way back from %s`, (page) => {
    expect(signInAt(page)).toBe(`/login`);
});

// The value doubles as a router path and as `origin + this` for an OAuth callback, so `//host` and `/\\host`
// (protocol-relative to a parser) are refused, along with anything that is not one plain rooted path.
it.each<[string | string[] | undefined]>([
    [`//evil.example`],
    [`/\\evil.example`],
    [`https://evil.example`],
    [`javascript:alert(1)`],
    [`/\t/evil.example`],
    [`/\r\n/evil.example`],
    [undefined],
    [[`/a`, `/b`]],
    [``],
])(`comes back to %j as the start page`, (returnTo) => {
    expect(returnPath(returnTo)).toBe(`/`);
});
