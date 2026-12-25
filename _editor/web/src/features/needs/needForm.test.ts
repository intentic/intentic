// A connection need's card asks only for what is missing; what it folds away must never be a box it still needs answered.
import type { CapabilityField } from "@intentic/extension-manifest";
import { afterSignIn, inView } from "./needForm";

const email: CapabilityField = { key: `email`, label: `Account address` };
const clientId: CapabilityField = { key: `clientId`, label: `Your own OAuth client ID`, advanced: true };
const privateKey: CapabilityField = { key: `privateKey`, label: `Key`, secret: true, optional: true };

it.each([
    [`a required box nobody answered`, inView(email, undefined, { email: `` }, undefined), true],
    [`one the agent filled in`, inView(email, undefined, { email: `ada@example.com` }, undefined), false],
    [`one the sign-in writes itself`, inView(email, undefined, { email: `` }, `googleSignIn`), false],
    [`an advanced one`, inView(clientId, undefined, {}, undefined), false],
    [`a key the sandbox makes, though optional`, inView(privateKey, `sshKey`, {}, undefined), true],
])(`keeps in view or folds %s`, (_name, shown, expected) => {
    expect(shown).toBe(expected);
});

it(`connects once a sign-in lands, and opens the fold when something it did not fill is still empty`, () => {
    expect(afterSignIn(`grant`, ``, true)).toBe(`connect`);
    expect(afterSignIn(`grant`, ``, false)).toBe(`show`);
    expect(afterSignIn(``, `grant`, true)).toBeUndefined();
    expect(afterSignIn(`grant`, `grant`, true)).toBeUndefined();
});
