import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { sessionLogin } from "./accountChip";

const accounts: OauthAccount[] = [
    { id: `work`, label: `Work`, email: `dawid@acme.com`, organization: `Acme`, connectedAt: 1 },
    { id: `plain`, label: `Dawid@Acme.com`, connectedAt: 1 },
    { id: `bob`, label: `bob@acme.com`, email: `bob@acme.com`, connectedAt: 1 },
    { id: `bob2`, label: `bob@gmail.com`, connectedAt: 1 },
    { id: `long`, label: `abcdefghijklmnopqrstuvwxyz@acme.com`, connectedAt: 1 },
];
const chip = (ran: string | undefined): string | undefined => sessionLogin(accounts, ran, undefined).badge?.label;

// The front identifies a login; the domain a pool of them shares names none, and stays only where it tells two apart.
it(`names the login that served the session by what tells it from the others, and draws nothing for one it cannot name`, () => {
    expect([`work`, `plain`, `bob`, `long`].map(chip)).toEqual([`Work`, `Dawid`, `bob@acme.com`, `abcdefghijklmnopqrstuvwxyz`]);
    // A disconnected login's id is a bare UUID, and the first connection would be a confidently wrong name.
    expect([undefined, `gone`].map(chip)).toEqual([undefined, undefined]);
});

// Owner and login side by side read as two people when they are one; somebody else's login keeps its chip, since whose
// quota paid is then news.
it(`says a colleague's own login on the colleague, and keeps the chip for anyone else's`, () => {
    const dawid = { kind: `person` as const, look: { email: `dawid@acme.com`, name: `dawid@acme.com`, short: `dawid`, hue: 0, mine: false } };
    expect(sessionLogin(accounts, `plain`, dawid)).toEqual({ own: `Their own` });
    expect(sessionLogin(accounts, `work`, dawid)).toEqual({ own: `Work, their own` });
    expect(sessionLogin(accounts, `bob`, dawid).badge?.label).toBe(`bob@acme.com`);
});
