// A connection need's card asks only for what is missing: Google Workspace's card is its sign-in and the read-only
// switch, with the rest folded; a pasted credential stays in view, what the agent filled in folds away. A sign-in that
// lands connects the card.
import type { CapabilityField } from "@intentic/extension-manifest";
import { afterSignIn, foldNames, inView, isSignIn } from "./needForm";

// Google Workspace's fields, as its manifest declares them (the parts the split reads).
const mode: CapabilityField = { key: `mode`, label: `Connect as`, default: `user`, options: [{ value: `user`, label: `Your Google account` }, { value: `domain`, label: `Whole company (Workspace admin)` }] };
const access: CapabilityField = { key: `access`, label: `What the agent may do`, default: `write`, options: [{ value: `write`, label: `Read & write` }, { value: `read`, label: `Read only` }] };
const refreshToken: CapabilityField = { key: `refreshToken`, label: `Google account`, secret: true, optional: true, signIn: `google` };
const email: CapabilityField = { key: `email`, label: `Account address` };
const clientId: CapabilityField = { key: `clientId`, label: `Your own OAuth client ID`, optional: true, advanced: true };
const serviceAccountKey: CapabilityField = { key: `serviceAccountKey`, label: `Service account key (JSON)`, secret: true, multiline: true };

const opened = { mode: `user`, access: `write`, refreshToken: ``, email: ``, clientId: ``, serviceAccountKey: `` };

it(`leads Google Workspace with its sign-in and the read-only switch, folding the rest`, () => {
    const lead = `googleSignIn` as const;
    expect(inView(refreshToken, lead, opened, lead)).toBe(true);
    expect(inView(access, undefined, opened, lead)).toBe(true);
    // A choice too long for one line, with its default answered, waits in the fold.
    expect(inView(mode, undefined, opened, lead)).toBe(false);
    // The sign-in writes the address itself.
    expect(inView(email, undefined, opened, lead)).toBe(false);
    expect(inView(clientId, undefined, opened, lead)).toBe(false);
});

it(`keeps a required box nobody answered in view, and folds what the agent filled in`, () => {
    expect(inView(serviceAccountKey, undefined, opened, undefined)).toBe(true);
    // Without a sign-in, nothing writes the address: it is asked for.
    expect(inView(email, undefined, opened, undefined)).toBe(true);
    expect(inView(email, undefined, { ...opened, email: `ada@example.com` }, undefined)).toBe(false);
});

it(`keeps a key the sandbox makes in view wherever it is`, () => {
    const privateKey: CapabilityField = { key: `privateKey`, label: `Key`, secret: true, optional: true };
    expect(inView(privateKey, `sshKey`, opened, undefined)).toBe(true);
    expect(isSignIn(`sshKey`)).toBe(false);
    expect(isSignIn(`microsoftSignIn`)).toBe(true);
});

it(`names three of what the fold holds and counts the rest`, () => {
    expect(foldNames([`Name`, `Connect as`])).toEqual({ named: `Name, Connect as`, more: 0 });
    expect(foldNames([`Name`, `Connect as`, `Account address`, `Client ID`, `Client secret`])).toEqual({ named: `Name, Connect as, Account address`, more: 2 });
});

it(`connects once a sign-in lands, and opens the fold when something it did not fill is still empty`, () => {
    expect(afterSignIn(`1//grant`, ``, true)).toBe(`connect`);
    expect(afterSignIn(`1//grant`, ``, false)).toBe(`show`);
    expect(afterSignIn(``, `1//grant`, true)).toBeUndefined();
    expect(afterSignIn(`1//grant`, `1//grant`, true)).toBeUndefined();
});
